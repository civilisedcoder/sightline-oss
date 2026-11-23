/**
 * Local AWS emulator override (e.g. Floci, http://localhost:4566) for testing.
 *
 * Off by default. Set SIGHTLINE_AWS_ENDPOINT to point every Sightline AWS SDK
 * client (and the hand-written CloudWatch Logs client) at a local emulator.
 * Only loopback hosts are accepted, so this can never redirect calls to a
 * third-party server; anything else throws at client construction. It is also
 * refused in production builds unless SIGHTLINE_AWS_ENDPOINT_ALLOW_PROD=1.
 */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function localAwsEndpoint(env: Record<string, string | undefined> = process.env): string | undefined {
  const raw = env.SIGHTLINE_AWS_ENDPOINT?.trim();
  if (!raw) return undefined;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("SIGHTLINE_AWS_ENDPOINT must be a URL like http://localhost:4566");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("SIGHTLINE_AWS_ENDPOINT must use http or https");
  if (!LOOPBACK.has(u.hostname)) throw new Error("SIGHTLINE_AWS_ENDPOINT may only point at localhost (local emulator testing)");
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
