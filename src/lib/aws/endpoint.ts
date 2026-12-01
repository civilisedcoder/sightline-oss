/**
 * Local AWS emulator override (e.g. Floci, http://localhost:4566) for testing.
 *
 * Off by default. Set SIGHTLINE_AWS_ENDPOINT to point every Sightline AWS SDK
 * client (and the hand-written CloudWatch Logs client) at a local emulator.
 * Only loopback hosts are accepted by default, so this can never redirect
 * calls to a third-party server; anything else throws at client construction.
 * It is also refused in production builds unless SIGHTLINE_AWS_ENDPOINT_ALLOW_PROD=1.
 *
 * Container and Kubernetes tests (Compose, kind) need the emulator on another
 * container or the host, not on loopback. List those hostnames explicitly in
 * SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS (comma-separated). Only single DNS labels
 * (e.g. `floci`), `host.docker.internal`, Kubernetes in-cluster names
 * (`*.svc.cluster.local`) and RFC1918 / loopback IPs are accepted — never a
 * public domain.
 */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const K8S_SVC = new RegExp(`^${LABEL}(?:\\.${LABEL}){0,2}\\.svc\\.cluster\\.local$`);
const SINGLE_LABEL = new RegExp(`^${LABEL}$`);
const RFC1918 =
  /^(?:10(?:\.\d{1,3}){3}|127(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2}|::1)$/;

export function isPermittedEmulatorHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  if (!h) return false;
  if (LOOPBACK.has(h) || h === "host.docker.internal") return true;
  if (SINGLE_LABEL.test(h) || K8S_SVC.test(h) || RFC1918.test(h)) return true;
  return false;
}

/** Extra hosts the operator listed in SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS. Throws if any entry is not permitted. */
export function allowedEmulatorHosts(env: Record<string, string | undefined> = process.env): Set<string> {
  const raw = env.SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS?.trim();
  const out = new Set<string>();
  if (!raw) return out;
  for (const part of raw.split(",")) {
    const h = part.trim().toLowerCase();
    if (!h) continue;
    if (!isPermittedEmulatorHost(h) || LOOPBACK.has(h)) {
      // Loopback is always allowed and does not belong in the extra list; public
      // or otherwise unexpected names are refused so a typo cannot widen the sink.
      if (!LOOPBACK.has(h)) {
        throw new Error(
          `SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS entry ${JSON.stringify(part.trim())} is not a permitted local hostname (use a single label, host.docker.internal, *.svc.cluster.local, or an RFC1918 / loopback IP)`,
        );
      }
    }
    out.add(h);
  }
  return out;
}

export function localAwsEndpoint(env: Record<string, string | undefined> = process.env): string | undefined {
  // Validate the allow-list even when the endpoint is unset, so a typo cannot sit unnoticed.
  if (env.SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS?.trim()) allowedEmulatorHosts(env);
  const raw = env.SIGHTLINE_AWS_ENDPOINT?.trim();
  if (!raw) return undefined;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("SIGHTLINE_AWS_ENDPOINT must be a URL like http://localhost:4566");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("SIGHTLINE_AWS_ENDPOINT must use http or https");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const permitted = LOOPBACK.has(host) || allowedEmulatorHosts(env).has(host);
  if (!permitted) {
    throw new Error(
      "SIGHTLINE_AWS_ENDPOINT may only point at localhost, or a hostname listed in SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS (local emulator testing)",
    );
  }
  if (u.username || u.password || (u.pathname !== "/" && u.pathname !== "") || u.search || u.hash)
    throw new Error("SIGHTLINE_AWS_ENDPOINT must be a bare origin, e.g. http://localhost:4566");
  if (env.NODE_ENV === "production" && env.SIGHTLINE_AWS_ENDPOINT_ALLOW_PROD !== "1")
    throw new Error("SIGHTLINE_AWS_ENDPOINT is for local testing; refused in production (set SIGHTLINE_AWS_ENDPOINT_ALLOW_PROD=1 to override)");
  return u.origin;
}

/**
 * Adds the local endpoint to an AWS SDK client config when the override is set;
 * otherwise returns it unchanged. S3 clients also need path-style addressing
 * (bucket.localhost does not resolve); other clients ignore that option.
 */
export function awsConfig<T extends object>(config?: T): T & { endpoint?: string; forcePathStyle?: boolean } {
  const endpoint = localAwsEndpoint();
  const base = (config ?? {}) as T;
  return endpoint ? { ...base, endpoint, forcePathStyle: true } : base;
}
