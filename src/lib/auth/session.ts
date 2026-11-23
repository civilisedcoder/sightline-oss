/**
 * Signed session tokens (Edge- and Node-compatible: Web Crypto only).
 *
 * Token: `v1.<base64url(JSON payload)>.<base64url(HMAC-SHA256)>`
 * payload: { sid: random 128-bit id, iat: issued (s), exp: expiry (s) }
 *
 * The HMAC key is SHA-256("sightline-session-v1\0" + secret), where secret is
 * SIGHTLINE_SESSION_SECRET if set, else SIGHTLINE_API_SECRET. The cookie never
 * contains the API secret. Changing either secret invalidates all sessions.
 */

export const SESSION_COOKIE = "sightline_auth";
export const DEFAULT_SESSION_TTL_HOURS = 12;

export interface SessionIdentity {
  /** Stable subject: "local-admin" for the API-secret login, else `<idp>:<sub>`. */
  sub: string;
  email?: string;
  name?: string;
  role: "viewer" | "editor" | "admin";
  /** local: API-secret login (admin). password: per-user local account. oidc: SSO. */
  idp: "local" | "oidc" | "password" | "saml";
  /** password accounts: the user's session version (bumped on reset/disable). */
  ver?: number;
}

export interface SessionPayload extends Partial<SessionIdentity> {
  sid: string;
  iat: number;
  exp: number;
}

const enc = new TextEncoder();

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("Web Crypto is not available");
  return s;
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function sessionSigningSecret(): string | undefined {
  const s = process.env.SIGHTLINE_SESSION_SECRET?.trim() || process.env.SIGHTLINE_API_SECRET?.trim();
  return s || undefined;
}

export function sessionTtlSeconds(): number {
  const h = Number.parseFloat(process.env.SIGHTLINE_SESSION_TTL_HOURS ?? "");
  const hours = Number.isFinite(h) && h > 0 ? Math.min(h, 24 * 30) : DEFAULT_SESSION_TTL_HOURS;
  return Math.round(hours * 3600);
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  const raw = await subtle().digest("SHA-256", enc.encode(`sightline-session-v1\0${secret}`));
  return subtle().importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** Issue a signed session token. */
export async function createSessionToken(
  opts: { secret?: string; nowMs?: number; ttlSeconds?: number; identity?: SessionIdentity } = {}
): Promise<{ token: string; payload: SessionPayload }> {
  const secret = opts.secret ?? sessionSigningSecret();
  if (!secret) throw new Error("No session secret configured");
  const iat = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  const sidBytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(sidBytes);
  const payload: SessionPayload = { sid: b64urlEncode(sidBytes), iat, exp: iat + (opts.ttlSeconds ?? sessionTtlSeconds()), ...(opts.identity ?? {}) };
  const body = b64urlEncode(enc.encode(JSON.stringify(payload)));
  const signingInput = `v1.${body}`;
  const sig = new Uint8Array(await subtle().sign("HMAC", await hmacKey(secret), enc.encode(signingInput)));
  return { token: `${signingInput}.${b64urlEncode(sig)}`, payload };
}

export type SessionCheck =
  | { ok: true; payload: SessionPayload }
  | { ok: false; reason: "missing" | "malformed" | "bad-signature" | "expired" | "no-secret" };

/** Verify signature (constant-time via WebCrypto verify) and expiry. */
export async function verifySessionToken(
  token: string | null | undefined,
  opts: { secret?: string; nowMs?: number } = {}
): Promise<SessionCheck> {
  if (!token) return { ok: false, reason: "missing" };
  const secret = opts.secret ?? sessionSigningSecret();
  if (!secret) return { ok: false, reason: "no-secret" };
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || token.length > 1024) return { ok: false, reason: "malformed" };
  const sig = b64urlDecode(parts[2]!);
  const body = b64urlDecode(parts[1]!);
  if (!sig || !body || sig.length !== 32) return { ok: false, reason: "malformed" };
  const valid = await subtle().verify("HMAC", await hmacKey(secret), sig as unknown as BufferSource, enc.encode(`v1.${parts[1]}`));
  if (!valid) return { ok: false, reason: "bad-signature" };
  let payload: SessionPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(body)) as SessionPayload;
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (typeof payload?.exp !== "number" || typeof payload.iat !== "number" || typeof payload.sid !== "string") {
    return { ok: false, reason: "malformed" };
  }
  if (payload.role !== undefined && !["viewer", "editor", "admin"].includes(payload.role)) return { ok: false, reason: "malformed" };
  const now = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  if (now >= payload.exp) return { ok: false, reason: "expired" };
  return { ok: true, payload };
}

/**
 * Constant-time string equality usable on the Edge runtime: hash both sides to
 * 32 bytes (equal length regardless of input) and XOR-accumulate.
 */
export async function constantTimeEqualEdge(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    subtle().digest("SHA-256", enc.encode(a)),
    subtle().digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

/** Read one cookie from a Cookie header. */
export function readCookie(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) {
      const v = rest.join("=").trim();
      if (!v) return null;
      try {
        return decodeURIComponent(v);
      } catch {
        return v;
      }
    }
  }
  return null;
}

/**
 * Whether to set `Secure` on the session cookie.
 * SIGHTLINE_COOKIE_SECURE=true|false forces it; otherwise Secure only when the
 * request arrived over https (directly or via x-forwarded-proto), so a
 * self-hosted plain-http install can still log in. Plain http exposes the
 * session cookie to the network: put Sightline behind TLS.
 */
export function shouldUseSecureCookie(request: { url: string; headers: Headers }): boolean {
  const forced = process.env.SIGHTLINE_COOKIE_SECURE?.trim().toLowerCase();
  if (forced === "true" || forced === "1") return true;
  if (forced === "false" || forced === "0") return false;
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (proto) return proto === "https";
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}
