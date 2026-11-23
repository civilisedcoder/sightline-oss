/**
 * MFA for local accounts: TOTP (RFC 6238: HMAC-SHA1, 30 s steps, 6 digits,
 * ±1 step of clock skew) plus 10 single-use recovery codes.
 *
 * - The TOTP secret (160 bits) is SecretBox-sealed at rest and shown once,
 *   at enrolment, as base32 and an otpauth:// URI.
 * - Each accepted step is remembered, so a code can't be replayed (also not
 *   the previous step's code once a later one was used).
 * - Recovery codes are 10 random 40-bit codes (xxxxx-xxxxx, base32), shown
 *   once, stored only as SHA-256 hashes (high-entropy, so a fast hash is
 *   fine) and removed when used.
 * - Wrong codes count towards the same 5-attempt / 15-minute login lockout
 *   as wrong passwords.
 * - After a correct password the browser gets a 5-minute signed MFA
 *   challenge (signed with a key separate from session cookies, so it can't
 *   be used as a session); only a valid code turns it into a session.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { openSecret, sealSecret } from "@/lib/security/secret-box";
import { updateDoc } from "@/lib/platform/docs";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { createSessionToken, sessionSigningSecret, verifySessionToken } from "./session";
import { getUser, isLocked, recordLoginFailure, clearLoginFailures, UserConfigError, USERS_KEY, type LocalUser } from "./users";

export const STEP_S = 30;
export const DIGITS = 6;
export const RECOVERY_CODES = 10;
export const CHALLENGE_TTL_S = 300;
const ISSUER = "Sightline";
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const c of clean) {
    const i = B32.indexOf(c);
    if (i < 0) throw new Error("invalid base32");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 4226 HOTP. */
export function hotp(secret: Buffer, counter: number, digits = DIGITS): string {
  const c = Buffer.alloc(8);
  c.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", secret).update(c).digest();
  const o = h[h.length - 1]! & 15;
  const n = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(n % 10 ** digits).padStart(digits, "0");
}

export const stepAt = (nowMs: number) => Math.floor(nowMs / 1000 / STEP_S);
export const totp = (secret: Buffer, nowMs: number) => hotp(secret, stepAt(nowMs));

const eq = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The step a code matches (now ±1), if any and newer than `lastStep`. */
export function matchStep(secret: Buffer, code: string, nowMs: number, lastStep = -1): number | undefined {
  if (!/^\d{6}$/.test(code)) return undefined;
  const now = stepAt(nowMs);
  let hit: number | undefined;
  for (const s of [now - 1, now, now + 1]) if (eq(hotp(secret, s), code) && s > lastStep) hit = s;
  return hit;
}

export const otpauthUri = (email: string, secretB32: string) => `otpauth://totp/${encodeURIComponent(`${ISSUER}:${email}`)}?secret=${secretB32}&issuer=${ISSUER}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_S}`;

const hashCode = (c: string) => createHash("sha256").update(`sightline-recovery-v1\0${c.toUpperCase().replace(/[^A-Z2-7]/g, "")}`).digest("hex");
export function newRecoveryCodes(): { plain: string[]; hashes: string[] } {
  const plain = Array.from({ length: RECOVERY_CODES }, () => {
    const s = base32Encode(randomBytes(7)).slice(0, 10);
    return `${s.slice(0, 5)}-${s.slice(5)}`.toLowerCase();
  });
  return { plain, hashes: plain.map(hashCode) };
}

const purpose = (id: string) => `user-mfa:${id}`;

async function mutate(id: string, fn: (u: LocalUser) => LocalUser, store: PlatformStore) {
  return updateDoc<LocalUser[], LocalUser>(
    USERS_KEY,
    [],
    (list) => {
      const u = list.find((x) => x.id === id);
      if (!u || u.disabled) throw new UserConfigError("Account not found");
      const next = fn(structuredClone(u));
      return { doc: list.map((x) => (x.id === id ? next : x)), result: next };
    },
    store
  );
}

/** Step 1: create a pending secret (replaces any earlier pending one). */
export async function startEnrolment(id: string, store: PlatformStore = getPlatformStore(), now = new Date()) {
  const u = await getUser(id, store);
  if (!u || u.disabled) throw new UserConfigError("Account not found");
  if (u.mfa) throw new UserConfigError("MFA is already on. Turn it off first to enrol a new authenticator.");
  const secret = base32Encode(randomBytes(20));
  const sealed = await sealSecret(secret, purpose(id));
  await mutate(id, (x) => ({ ...x, mfaSetup: { secret: sealed, createdAt: now.toISOString() } }), store);
  return { secret, otpauthUri: otpauthUri(u.email, secret) };
}

/** Step 2: confirm with a code; returns the recovery codes (shown once). */
export async function confirmEnrolment(id: string, code: unknown, store: PlatformStore = getPlatformStore(), nowMs = Date.now()) {
  const u = await getUser(id, store);
  if (!u?.mfaSetup) throw new UserConfigError("Start MFA setup first");
  if (nowMs - Date.parse(u.mfaSetup.createdAt) > 15 * 60_000) throw new UserConfigError("Setup expired; start again");
  const secret = base32Decode((await openSecret(u.mfaSetup.secret, purpose(id))).value);
  const step = matchStep(secret, String(code ?? "").trim(), nowMs);
  if (step === undefined) throw new UserConfigError("That code isn't right. Check your device's clock and try again.");
  const codes = newRecoveryCodes();
  const sealed = u.mfaSetup.secret;
  await mutate(id, (x) => {
    delete x.mfaSetup;
    // Other sessions were signed in without MFA: end them.
    return { ...x, mfa: { secret: sealed, enabledAt: new Date(nowMs).toISOString(), lastStep: step, recovery: codes.hashes }, sessionVersion: x.sessionVersion + 1, updatedAt: new Date(nowMs).toISOString() };
  }, store);
  return { recoveryCodes: codes.plain };
}

export type MfaCheck = { ok: true; user: LocalUser; usedRecovery: boolean; recoveryLeft: number } | { ok: false; reason: "invalid" | "locked" };

/** Verify a TOTP or recovery code for a user (consumes it). Failures count towards lockout. */
export async function verifyMfa(id: string, input: { code?: unknown; recoveryCode?: unknown }, store: PlatformStore = getPlatformStore(), nowMs = Date.now()): Promise<MfaCheck> {
  const u = await getUser(id, store);
  if (!u || u.disabled || !u.mfa) return { ok: false, reason: "invalid" };
  if (await isLocked(u.email, store, nowMs)) return { ok: false, reason: "locked" };
  const m = u.mfa;
  if (typeof input.recoveryCode === "string" && input.recoveryCode.trim()) {
    const h = hashCode(input.recoveryCode.slice(0, 40));
    if (m.recovery.some((x) => eq(x, h))) {
      const next = await mutate(id, (x) => ({ ...x, mfa: { ...x.mfa!, recovery: x.mfa!.recovery.filter((r) => r !== h) } }), store);
      await clearLoginFailures(u.email, store);
      return { ok: true, user: next, usedRecovery: true, recoveryLeft: next.mfa!.recovery.length };
    }
  } else if (typeof input.code === "string") {
    const secret = base32Decode((await openSecret(m.secret, purpose(id))).value);
    const step = matchStep(secret, input.code.trim(), nowMs, m.lastStep);
    if (step !== undefined) {
      let replay = false;
      const next = await mutate(id, (x) => {
        if (step <= x.mfa!.lastStep) replay = true;
        return replay ? x : { ...x, mfa: { ...x.mfa!, lastStep: step } };
      }, store);
      if (!replay) {
        await clearLoginFailures(u.email, store);
        return { ok: true, user: next, usedRecovery: false, recoveryLeft: next.mfa!.recovery.length };
      }
    }
  }
  await recordLoginFailure(u.email, store, nowMs);
  return { ok: false, reason: (await isLocked(u.email, store, nowMs)) ? "locked" : "invalid" };
}

/** Turn MFA off (self: needs a valid code; admin reset: `force`). Ends other sessions. */
export async function disableMfa(id: string, store: PlatformStore = getPlatformStore(), now = new Date()) {
  return mutate(id, (x) => {
    delete x.mfa;
    delete x.mfaSetup;
    return { ...x, sessionVersion: x.sessionVersion + 1, updatedAt: now.toISOString() };
  }, store);
}

export async function regenerateRecoveryCodes(id: string, store: PlatformStore = getPlatformStore()) {
  const codes = newRecoveryCodes();
  await mutate(id, (x) => {
    if (!x.mfa) throw new UserConfigError("MFA is off");
    return { ...x, mfa: { ...x.mfa, recovery: codes.hashes } };
  }, store);
  return { recoveryCodes: codes.plain };
}

const challengeSecret = () => {
  const s = sessionSigningSecret();
  return s ? `sightline-mfa-challenge-v1\0${s}` : undefined;
};

export async function createChallenge(u: LocalUser, nowMs = Date.now()) {
  const secret = challengeSecret();
  if (!secret) throw new Error("No session secret configured");
  return (await createSessionToken({ secret, nowMs, ttlSeconds: CHALLENGE_TTL_S, identity: { sub: `user:${u.id}`, email: u.email, role: u.role, idp: "password", ver: u.sessionVersion } })).token;
}

/** The user id a challenge was issued for, if valid, unexpired and the account unchanged since. */
export async function readChallenge(token: unknown, store: PlatformStore = getPlatformStore(), nowMs = Date.now()): Promise<LocalUser | undefined> {
  if (typeof token !== "string") return undefined;
  const r = await verifySessionToken(token, { secret: challengeSecret(), nowMs });
  if (!r.ok || r.payload.idp !== "password" || !r.payload.sub?.startsWith("user:")) return undefined;
  const u = await getUser(r.payload.sub.slice(5), store);
  if (!u || u.disabled || u.sessionVersion !== r.payload.ver || !u.mfa) return undefined;
  return u;
}

/** SIGHTLINE_REQUIRE_MFA=1: local accounts must enrol before using anything else. */
export const mfaRequired = () => process.env.SIGHTLINE_REQUIRE_MFA === "1";
