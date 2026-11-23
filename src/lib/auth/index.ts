/**
 * Sightline API / UI auth.
 * - Programmatic: Authorization: Bearer <SIGHTLINE_API_SECRET> or
 *   x-sightline-secret (compared in constant time).
 * - Browser: signed session cookie issued by POST /api/auth/login (see ./session).
 *   The cookie never contains the API secret; legacy raw-secret cookies are rejected.
 * Never commit the secret.
 */

import { createHash, timingSafeEqual } from "crypto";
import {
  SESSION_COOKIE,
  createSessionToken,
  readCookie,
  sessionTtlSeconds,
  shouldUseSecureCookie,
  verifySessionToken,
  type SessionIdentity,
} from "./session";
import { audit, clientIp } from "@/lib/platform/audit";
import { isRole, requiredRole, roleAtLeast, type Role } from "./rbac";
import { sessionUser } from "./users";

export const AUTH_COOKIE = SESSION_COOKIE;
export const SETUP_MESSAGE =
  "Set the SIGHTLINE_API_SECRET environment variable before using Sightline. See README (Auth).";

export function getApiSecret(): string | undefined {
  const value = process.env.SIGHTLINE_API_SECRET?.trim();
  return value ? value : undefined;
}

export function isAuthConfigured(): boolean {
  return Boolean(getApiSecret());
}

/**
 * Constant-time comparison: both sides are hashed to 32 bytes first so
 * timingSafeEqual always sees equal lengths and the secret length doesn't leak.
 */
export function secretsMatch(presented: string | null | undefined, expected: string): boolean {
  if (typeof presented !== "string") return false;
  const a = createHash("sha256").update(presented, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b) && presented.length > 0;
}

/** Secret presented via Authorization: Bearer or x-sightline-secret (never the cookie). */
export function extractPresentedSecret(headers: Headers): string | null {
  const auth = headers.get("authorization");
  if (auth) {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match?.[1]) return match[1].trim();
  }
  const headerSecret = headers.get("x-sightline-secret");
  if (headerSecret?.trim()) return headerSecret.trim();
  return null;
}

/** Routes a local account may use before it has enrolled in MFA (when required). */
const MFA_PENDING_OK = ["/api/auth/me", "/api/auth/mfa", "/api/auth/password", "/api/auth/logout"];

export function extractSessionToken(headers: Headers): string | null {
  return readCookie(headers.get("cookie"), AUTH_COOKIE);
}

export interface Principal {
  /** "api-secret", "local-admin" or "oidc:<issuer-host>:<sub>". */
  sub: string;
  email?: string;
  name?: string;
  role: Role;
  via: "api-secret" | "local" | "oidc" | "password" | "saml";
  /** SIGHTLINE_REQUIRE_MFA=1 and this local account hasn't enrolled yet: only account/MFA routes work. */
  mfaPending?: boolean;
}

export type AuthResult =
  | { ok: true; via: "header" | "session"; principal: Principal }
  | { ok: false; status: 401 | 403 | 503; body: Record<string, string> };

/** Who is calling (no role check). The API secret and legacy sessions are admin. */
export async function identifyRequest(request: Request): Promise<{ via: "header" | "session"; principal: Principal } | "no-secret" | null> {
  const secret = getApiSecret();
  if (!secret) return "no-secret";
  const presented = extractPresentedSecret(request.headers);
  if (presented !== null) return secretsMatch(presented, secret) ? { via: "header", principal: { sub: "api-secret", role: "admin", via: "api-secret" } } : null;
  const session = await verifySessionToken(extractSessionToken(request.headers));
  if (!session.ok) return null;
  const p = session.payload;
  if (p.idp === "oidc" && p.sub && isRole(p.role)) return { via: "session", principal: { sub: p.sub, email: p.email, name: p.name, role: p.role, via: "oidc" } };
  if (p.idp === "saml" && p.sub?.startsWith("saml:") && isRole(p.role)) return { via: "session", principal: { sub: p.sub, email: p.email, name: p.name, role: p.role, via: "saml" } };
  if (p.idp === "password") {
    // Re-read the account on every call: disable, delete, demote and reset apply at once.
    const u = p.sub ? await sessionUser(p.sub, p.ver) : null;
    if (!u) return null;
    return { via: "session", principal: { sub: p.sub!, email: u.email, name: u.name, role: u.role, via: "password", ...(process.env.SIGHTLINE_REQUIRE_MFA === "1" && !u.mfa ? { mfaPending: true } : {}) } };
  }
  return { via: "session", principal: { sub: "local-admin", role: "admin", via: "local" } };
}

/**
 * Authorize an API request: 503 if auth is unconfigured, 401 if unauthenticated,
 * 403 if the caller's role is below the route's requirement (src/lib/auth/rbac.ts).
 * Mutating requests and denials are written to the audit log.
 */
export async function authorizeRequest(request: Request, opts: { require?: Role } = {}): Promise<AuthResult> {
  const who = await identifyRequest(request);
  if (who === "no-secret") return { ok: false, status: 503, body: { error: "Auth not configured", detail: SETUP_MESSAGE } };
  if (!who) {
    return {
      ok: false,
      status: 401,
      body: {
        error: "Unauthorized",
        detail: "Provide Authorization: Bearer <SIGHTLINE_API_SECRET>, x-sightline-secret header, or log in at /login.",
      },
    };
  }
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const req = opts.require ?? requiredRole(url.pathname, method);
  // "public"/"cron" routes do their own checks; a signed-in caller still needs viewer.
  const min: Role = isRole(req) ? req : "viewer";
  const { principal } = who;
  if (principal.mfaPending && !MFA_PENDING_OK.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`))) {
    return { ok: false, status: 403, body: { error: "MFA required", detail: "Set up two-factor authentication on your account page before using Sightline." } };
  }
  const actor = { sub: principal.sub, email: principal.email, role: principal.role, via: principal.via };
  if (!roleAtLeast(principal.role, min)) {
    await audit({ action: "auth.denied", actor, target: `${method} ${url.pathname}`, outcome: "denied", details: { required: min }, ip: clientIp(request.headers) });
    return { ok: false, status: 403, body: { error: "Forbidden", detail: `This action needs the ${min} role; you are ${principal.role}.` } };
  }
  if (method !== "GET" && method !== "HEAD") {
    await audit({ action: "api.change", actor, target: `${method} ${url.pathname}`, ip: clientIp(request.headers) });
  }
  return { ok: true, via: who.via, principal };
}

function cookieAttrs(request: { url: string; headers: Headers }, maxAge: number): string {
  const secure = shouldUseSecureCookie(request) ? "; Secure" : "";
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

/** Build Set-Cookie for a fresh signed session. */
export async function buildSessionCookie(request: { url: string; headers: Headers }, identity?: SessionIdentity): Promise<string> {
  const ttl = sessionTtlSeconds();
  const { token } = await createSessionToken({ ttlSeconds: ttl, identity: identity ?? { sub: "local-admin", role: "admin", idp: "local" } });
  return `${AUTH_COOKIE}=${token}; ${cookieAttrs(request, ttl)}`;
}

export function clearAuthCookie(request: { url: string; headers: Headers }): string {
  return `${AUTH_COOKIE}=; ${cookieAttrs(request, 0)}`;
}

export type { Role } from "./rbac";
export { shouldUseSecureCookie, verifySessionToken, createSessionToken } from "./session";
