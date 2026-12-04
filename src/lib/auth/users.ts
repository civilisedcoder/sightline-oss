/**
 * Per-user local accounts (email + password) with roles, for teams without
 * an IdP or alongside SSO. Passwords are hashed with scrypt (N=2^15, r=8,
 * p=1, 16-byte salt, 64-byte key) and never stored, logged or returned.
 *
 * Sessions carry `sub = user:<id>` and the user's session version; every API
 * call re-reads the user, so disabling, deleting, demoting or resetting a
 * password takes effect immediately (not at token expiry).
 * Login failures lock an email for 15 minutes after 5 attempts.
 */
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "crypto";
import { readDoc, updateDoc } from "@/lib/platform/docs";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { isRole, type Role } from "./rbac";
import { ConfigError } from "@/lib/platform/config-error";

export interface LocalUser {
  id: string;
  email: string;
  name?: string;
  role: Role;
  /** scrypt$<N>$<r>$<p>$<salt b64>$<hash b64> */
  passwordHash: string;
  disabled: boolean;
  /** Bumped on password change / reset / disable: old sessions stop working. */
  sessionVersion: number;
  mustChangePassword: boolean;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  lastLoginAt?: string;
  /** TOTP MFA (./mfa.ts). `secret` is SecretBox-sealed; recovery codes are SHA-256 hashes. */
  mfa?: { secret: string; enabledAt: string; lastStep: number; recovery: string[] };
  /** Pending enrolment (sealed secret), confirmed with a first code. */
  mfaSetup?: { secret: string; createdAt: string };
}

export type PublicUser = Omit<LocalUser, "passwordHash" | "mfa" | "mfaSetup"> & { mfaEnabled: boolean; recoveryCodesLeft?: number };
export class UserConfigError extends ConfigError {}

const KEY = "users";
export const USERS_KEY = KEY;
const FAIL_KEY = "login-failures";
export const MAX_USERS = 500;
export const MAX_FAILURES = 5;
export const LOCK_MS = 15 * 60_000;
const N = 1 << 15;
const R = 8;
const P = 1;
const KEYLEN = 64;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;

function scrypt(password: string, salt: Buffer, n = N, r = R, p = P): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password.normalize("NFKC"), salt, KEYLEN, { N: n, r, p, maxmem: 128 * n * r * 2 }, (err, key) => (err ? reject(err) : resolve(key)))
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const m = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+)$/.exec(stored);
  if (!m) return false;
  const [n, r, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (n > 1 << 20 || r > 32 || p > 4) return false;
  const want = Buffer.from(m[5]!, "base64");
  const got = await scrypt(password, Buffer.from(m[4]!, "base64"), n, r, p);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** Same cost as a real check, so unknown emails can't be found by timing. */
let dummy: Promise<string> | undefined;
const dummyHash = () => (dummy ??= hashPassword(randomBytes(16).toString("hex")));

export function checkPasswordPolicy(password: unknown, email?: string): string {
  if (typeof password !== "string") throw new UserConfigError("Password is required");
  if (password.length < 12) throw new UserConfigError("Password must be at least 12 characters");
  if (password.length > 256) throw new UserConfigError("Password is too long");
  const lower = password.toLowerCase();
  if (email && lower.includes(email.toLowerCase().split("@")[0]!) && email.split("@")[0]!.length >= 4) throw new UserConfigError("Password must not contain your email name");
  if (/^(.)\1+$/.test(password) || ["password1234", "sightline123", "123456789012", "qwertyuiopas"].some((w) => lower.startsWith(w))) throw new UserConfigError("Password is too easy to guess");
  return password;
}

export const publicUser = (u: LocalUser): PublicUser => {
  const out: Partial<LocalUser> = { ...u };
  delete out.passwordHash;
  delete out.mfa;
  delete out.mfaSetup;
  return { ...(out as Omit<PublicUser, "mfaEnabled">), mfaEnabled: !!u.mfa, ...(u.mfa ? { recoveryCodesLeft: u.mfa.recovery.length } : {}) };
};
export const userSub = (u: Pick<LocalUser, "id">) => `user:${u.id}`;

export const listUsers = (store: PlatformStore = getPlatformStore()) => readDoc<LocalUser[]>(KEY, [], store);
export const getUser = async (id: string, store: PlatformStore = getPlatformStore()) => (await listUsers(store)).find((u) => u.id === id);

const cleanEmail = (v: unknown) => {
  const e = String(v ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(e)) throw new UserConfigError("A valid email is required");
  return e;
};
const cleanName = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 100) : undefined);

export async function createUser(raw: unknown, by: string, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<PublicUser> {
  const r = (raw ?? {}) as Record<string, unknown>;
  const email = cleanEmail(r.email);
  if (!isRole(r.role)) throw new UserConfigError("Role must be viewer, editor or admin");
  const password = checkPasswordPolicy(r.password, email);
  const passwordHash = await hashPassword(password);
  return updateDoc<LocalUser[], PublicUser>(
    KEY,
    [],
    (list) => {
      if (list.some((u) => u.email === email)) throw new UserConfigError("A user with this email already exists");
      if (list.length >= MAX_USERS) throw new UserConfigError(`At most ${MAX_USERS} local users`);
      const u: LocalUser = {
        id: randomBytes(8).toString("hex"),
        email,
        name: cleanName(r.name),
        role: r.role as Role,
        passwordHash,
        disabled: false,
        sessionVersion: 1,
        mustChangePassword: r.mustChangePassword !== false,
        createdAt: now.toISOString(),
        createdBy: by,
        updatedAt: now.toISOString(),
      };
      return { doc: [...list, u], result: publicUser(u) };
    },
    store
  );
}

/**
 * First-run setup: create the first admin. Allowed only while no admin account
 * exists (disabled admins count too). The check and the insert run inside one
 * `updateDoc` of the users document, which is serialised in-process and, on
 * Postgres, across app instances (advisory lock), so of several concurrent
 * first-run requests exactly one succeeds.
 */
export async function firstRunStatus(store: PlatformStore = getPlatformStore()): Promise<{ needsSetup: boolean }> {
  return { needsSetup: !(await listUsers(store)).some((u) => u.role === "admin") };
}

export class FirstRunClosedError extends UserConfigError {}

export async function createFirstAdmin(raw: unknown, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<PublicUser> {
  const r = (raw ?? {}) as Record<string, unknown>;
  const email = cleanEmail(r.email);
  const password = checkPasswordPolicy(r.password, email);
  if (r.confirmPassword !== undefined && r.confirmPassword !== password) throw new UserConfigError("The passwords don't match");
  const passwordHash = await hashPassword(password);
  return updateDoc<LocalUser[], PublicUser>(
    KEY,
    [],
    (list) => {
      if (list.some((u) => u.role === "admin")) throw new FirstRunClosedError("Setup is already complete. Sign in instead.");
      if (list.some((u) => u.email === email)) throw new UserConfigError("A user with this email already exists");
      if (list.length >= MAX_USERS) throw new UserConfigError(`At most ${MAX_USERS} local users`);
      const u: LocalUser = {
        id: randomBytes(8).toString("hex"),
        email,
        name: cleanName(r.name),
        role: "admin",
        passwordHash,
        disabled: false,
        sessionVersion: 1,
        // The admin chose this password themselves.
        mustChangePassword: false,
        createdAt: now.toISOString(),
        createdBy: "first-run",
        updatedAt: now.toISOString(),
      };
      return { doc: [...list, u], result: publicUser(u) };
    },
    store
  );
}

/** Admin edit: name, role, disabled, or a password reset. `self` blocks locking yourself out. */
export async function updateUser(id: string, raw: unknown, opts: { selfSub?: string }, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<PublicUser> {
  const r = (raw ?? {}) as Record<string, unknown>;
  const newHash = r.password !== undefined && r.password !== "" ? await hashPassword(checkPasswordPolicy(r.password)) : undefined;
  return updateDoc<LocalUser[], PublicUser>(
    KEY,
    [],
    (list) => {
      const u = list.find((x) => x.id === id);
      if (!u) throw new UserConfigError("User not found");
      const self = opts.selfSub === userSub(u);
      const next: LocalUser = { ...u, updatedAt: now.toISOString() };
      if (r.name !== undefined) next.name = cleanName(r.name);
      if (r.role !== undefined) {
        if (!isRole(r.role)) throw new UserConfigError("Role must be viewer, editor or admin");
        if (self && r.role !== "admin") throw new UserConfigError("You can't remove your own admin role");
        // The middleware gates pages on the role in the cookie, so a role change signs the user out.
        if (next.role !== r.role) next.sessionVersion++;
        next.role = r.role;
      }
      if (r.disabled !== undefined) {
        if (self && r.disabled === true) throw new UserConfigError("You can't disable your own account");
        next.disabled = r.disabled === true;
        if (next.disabled) next.sessionVersion++;
      }
      if (r.resetMfa === true) {
        if (self) throw new UserConfigError("Turn off your own MFA from your account page");
        delete next.mfa;
        delete next.mfaSetup;
        next.sessionVersion++;
      }
      if (newHash) {
        next.passwordHash = newHash;
        next.sessionVersion++;
        next.mustChangePassword = !self;
      }
      return { doc: list.map((x) => (x.id === id ? next : x)), result: publicUser(next) };
    },
    store
  );
}

export async function deleteUser(id: string, opts: { selfSub?: string }, store: PlatformStore = getPlatformStore()): Promise<boolean> {
  return updateDoc<LocalUser[], boolean>(
    KEY,
    [],
    (list) => {
      const u = list.find((x) => x.id === id);
      if (u && opts.selfSub === userSub(u)) throw new UserConfigError("You can't delete your own account");
      return { doc: list.filter((x) => x.id !== id), result: Boolean(u) };
    },
    store
  );
}

/** Self-service password change (needs the current password). */
export async function changeOwnPassword(id: string, current: unknown, next: unknown, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<LocalUser> {
  const u = await getUser(id, store);
  if (!u || u.disabled) throw new UserConfigError("Account not found");
  if (typeof current !== "string" || !(await verifyPassword(current, u.passwordHash))) throw new UserConfigError("Current password is wrong");
  const pw = checkPasswordPolicy(next, u.email);
  if (pw === current) throw new UserConfigError("Choose a new password");
  const hash = await hashPassword(pw);
  return updateDoc<LocalUser[], LocalUser>(
    KEY,
    [],
    (list) => {
      const cur = list.find((x) => x.id === id);
      if (!cur) throw new UserConfigError("Account not found");
      const upd = { ...cur, passwordHash: hash, sessionVersion: cur.sessionVersion + 1, mustChangePassword: false, updatedAt: now.toISOString() };
      return { doc: list.map((x) => (x.id === id ? upd : x)), result: upd };
    },
    store
  );
}

interface Failures {
  [email: string]: { count: number; first: number; lockedUntil?: number };
}

export type LoginResult = { ok: true; user: LocalUser } | { ok: false; reason: "invalid" | "locked" | "disabled" };

/** Verify email + password with lockout. Always does one scrypt, found or not. */
export async function verifyLogin(emailRaw: unknown, password: unknown, store: PlatformStore = getPlatformStore(), nowMs = Date.now()): Promise<LoginResult> {
  const email = String(emailRaw ?? "").trim().toLowerCase().slice(0, 254);
  const pw = typeof password === "string" ? password.slice(0, 256) : "";
  const fails = await readDoc<Failures>(FAIL_KEY, {}, store);
  const f = fails[email];
  if (f?.lockedUntil && f.lockedUntil > nowMs) {
    await verifyPassword(pw, await dummyHash());
    return { ok: false, reason: "locked" };
  }
  const user = (await listUsers(store)).find((u) => u.email === email);
  const ok = await verifyPassword(pw, user?.passwordHash ?? (await dummyHash()));
  if (ok && user && !user.disabled) {
    // With MFA on, failures are cleared only by a correct code, so a known password can't reset the code-guessing budget.
    if (!user.mfa) await clearLoginFailures(email, store);
    const now = new Date(nowMs).toISOString();
    await updateDoc<LocalUser[], void>(KEY, [], (list) => ({ doc: list.map((u) => (u.id === user.id ? { ...u, lastLoginAt: now } : u)), result: undefined }), store);
    return { ok: true, user };
  }
  await recordLoginFailure(email, store, nowMs);
  return { ok: false, reason: ok && user?.disabled ? "disabled" : "invalid" };
}

export async function isLocked(email: string, store: PlatformStore = getPlatformStore(), nowMs = Date.now()): Promise<boolean> {
  const f = (await readDoc<Failures>(FAIL_KEY, {}, store))[email];
  return !!(f?.lockedUntil && f.lockedUntil > nowMs);
}

export async function clearLoginFailures(email: string, store: PlatformStore = getPlatformStore()) {
  await updateDoc<Failures, void>(FAIL_KEY, {}, (doc) => {
    delete doc[email];
    return { doc, result: undefined };
  }, store);
}

export async function recordLoginFailure(email: string, store: PlatformStore = getPlatformStore(), nowMs = Date.now()) {
  await updateDoc<Failures, void>(FAIL_KEY, {}, (doc) => {
    for (const [k, v] of Object.entries(doc)) if (nowMs - v.first > LOCK_MS && !(v.lockedUntil && v.lockedUntil > nowMs)) delete doc[k];
    const cur = doc[email] && nowMs - doc[email]!.first <= LOCK_MS ? doc[email]! : { count: 0, first: nowMs };
    cur.count++;
    if (cur.count >= MAX_FAILURES) cur.lockedUntil = nowMs + LOCK_MS;
    doc[email] = cur;
    // Bound the document size under a spray of random emails.
    const keys = Object.keys(doc);
    if (keys.length > 5000) for (const k of keys.slice(0, keys.length - 5000)) delete doc[k];
    return { doc, result: undefined };
  }, store);
}

/** Session check for a `user:<id>` subject: current role, or null if gone/disabled/stale. */
export async function sessionUser(sub: string, ver: number | undefined, store: PlatformStore = getPlatformStore()): Promise<LocalUser | null> {
  const id = sub.startsWith("user:") ? sub.slice(5) : "";
  const u = id ? await getUser(id, store) : undefined;
  if (!u || u.disabled || u.sessionVersion !== ver) return null;
  return u;
}
