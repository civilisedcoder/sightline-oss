/**
 * Offline licence verification. A licence key is a compact JWS (JWT) signed
 * with Ed25519 (alg EdDSA) by the Sightline licence issuer. Verification needs
 * only the public keys in public-keys.ts: no network call, no phone-home.
 *
 * Claims: iss "sightline-licensing", aud "sightline", sub (customer id), jti,
 * iat, nbf, exp (required), tier (label), features (enterprise feature ids, or
 * ["*"] for all), optional maxAccounts. Unknown feature ids are ignored, so an
 * older build accepts a newer licence.
 *
 * Fails closed: a missing, malformed, wrongly signed, not-yet-valid or expired
 * key enables no enterprise features. Core features never depend on this.
 */
import { decodeProtectedHeader, importSPKI, jwtVerify, } from "jose";
import { EE_FEATURES, isEeFeature, type EeFeature } from "./features";
import { LICENCE_PUBLIC_KEYS } from "./public-keys";

export const LICENCE_ISSUER = "sightline-licensing";
export const LICENCE_AUDIENCE = "sightline";
export const LICENCE_TYP = "sightline-licence+jwt";
/** Keys longer than this are rejected before parsing. */
const MAX_KEY_LENGTH = 8192;

export type LicenceState = "none" | "valid" | "invalid" | "expired" | "not-yet-valid";

export interface LicenceStatus {
  state: LicenceState;
  features: EeFeature[];
  /** Present when state is valid / expired / not-yet-valid. Never contains the key itself. */
  licensee?: string;
  tier?: string;
  licenceId?: string;
  keyId?: string;
  expiresAt?: string;
  maxAccounts?: number;
  /** Short reason for invalid keys (no key material). */
  reason?: string;
}

const NONE: LicenceStatus = { state: "none", features: [] };

const keyCache = new Map<string, Promise<CryptoKey>>();
function importKey(pem: string) {
  let k = keyCache.get(pem);
  if (!k) {
    k = importSPKI(pem, "EdDSA");
    keyCache.set(pem, k);
  }
  return k;
}

function featuresFrom(raw: unknown): EeFeature[] {
  if (!Array.isArray(raw)) return [];
  if (raw.includes("*")) return [...EE_FEATURES];
  return EE_FEATURES.filter((f) => raw.some((r) => r === f && isEeFeature(r)));
}

export async function verifyLicence(
  token: string | null | undefined,
  opts: { keys?: Readonly<Record<string, string>>; now?: Date } = {}
): Promise<LicenceStatus> {
  const key = (token ?? "").trim();
  if (!key) return NONE;
  if (key.length > MAX_KEY_LENGTH) return { state: "invalid", features: [], reason: "licence key too long" };
  const keys = opts.keys ?? LICENCE_PUBLIC_KEYS;
  const now = opts.now ?? new Date();
  let kid: string | undefined;
  try {
    const h = decodeProtectedHeader(key);
    kid = typeof h.kid === "string" ? h.kid : undefined;
    if (h.alg !== "EdDSA") return { state: "invalid", features: [], reason: "unsupported algorithm" };
    if (h.typ !== LICENCE_TYP) return { state: "invalid", features: [], reason: "not a Sightline licence" };
  } catch {
    return { state: "invalid", features: [], reason: "malformed licence key" };
  }
  const pem = kid && Object.prototype.hasOwnProperty.call(keys, kid) ? keys[kid] : undefined;
  if (!pem) return { state: "invalid", features: [], reason: "unknown signing key", keyId: kid };
  const nowSec = Math.floor(now.getTime() / 1000);
  try {
    const { payload } = await jwtVerify(key, await importKey(pem), {
      algorithms: ["EdDSA"],
      issuer: LICENCE_ISSUER,
      audience: LICENCE_AUDIENCE,
      typ: LICENCE_TYP,
      currentDate: now,
      requiredClaims: ["exp", "sub", "iat"],
      clockTolerance: 0,
    });
    // jwtVerify already enforces exp/nbf; keep the details for status reporting.
    const base = {
      licensee: String(payload.sub).slice(0, 120),
      tier: typeof payload.tier === "string" ? payload.tier.slice(0, 40) : undefined,
      licenceId: typeof payload.jti === "string" ? payload.jti.slice(0, 80) : undefined,
      keyId: kid,
      expiresAt: new Date((payload.exp as number) * 1000).toISOString(),
      maxAccounts: typeof payload.maxAccounts === "number" && payload.maxAccounts > 0 ? Math.floor(payload.maxAccounts) : undefined,
    };
    if ((payload.exp as number) <= nowSec) return { state: "expired", features: [], ...base };
    return { state: "valid", features: featuresFrom(payload.features), ...base };
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "ERR_JWT_EXPIRED") {
      const claims = safeClaims(key);
      return { state: "expired", features: [], keyId: kid, licensee: claims.sub, expiresAt: claims.exp ? new Date(claims.exp * 1000).toISOString() : undefined };
    }
    if (code === "ERR_JWT_CLAIM_VALIDATION_FAILED" && (e as { claim?: string }).claim === "nbf") return { state: "not-yet-valid", features: [], keyId: kid };
    return { state: "invalid", features: [], keyId: kid, reason: code === "ERR_JWS_SIGNATURE_VERIFICATION_FAILED" ? "bad signature" : "licence claims rejected" };
  }
}

/** Unverified claims, only used to describe an expired (already signature-checked) key. */
function safeClaims(token: string): { sub?: string; exp?: number } {
  try {
    const p = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { sub?: unknown; exp?: unknown };
    return { sub: typeof p.sub === "string" ? p.sub.slice(0, 120) : undefined, exp: typeof p.exp === "number" ? p.exp : undefined };
  } catch {
    return {};
  }
}
