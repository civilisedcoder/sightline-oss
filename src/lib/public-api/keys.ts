/**
 * Public API keys. A key is `slk_<id>_<secret>`; only the SHA-256 of the whole
 * key is stored, so a store leak doesn't leak keys. Keys carry scoped
 * permissions (read and optional write), may expire, and can be revoked at once.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readDoc, updateDoc } from "@/lib/platform/docs";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";

export const API_SCOPES = [
  "scans:read",
  "opportunities:read",
  "iac:read",
  "reports:read",
  "reports:write",
  "virtual-tags:read",
  "virtual-tags:write",
  "budgets:read",
  "budgets:write",
  "dashboards:read",
  "dashboards:write",
  "notifications:read",
  "notifications:write",
  "custom-providers:read",
  "custom-providers:write",
  "unit-metrics:read",
  "unit-metrics:write",
  "llm-usage:read",
  "costs:read",
] as const;
export type ApiScope = (typeof API_SCOPES)[number];
export const MAX_KEYS = 50;
const DOC = "api-keys";
const KEY_RE = /^slk_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/;

export interface ApiKeyRecord {
  id: string;
  name: string;
  /** First characters shown in the UI, e.g. "slk_1a2b3c4d…". */
  prefix: string;
  hash: string;
  scopes: ApiScope[];
  createdBy: string;
  createdAt: string;
  expiresAt?: string;
  lastUsedAt?: string;
  revokedAt?: string;
}
export type PublicApiKey = Omit<ApiKeyRecord, "hash"> & { active: boolean };

export class ApiKeyError extends Error {}

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const active = (k: ApiKeyRecord, now = Date.now()) => !k.revokedAt && (!k.expiresAt || Date.parse(k.expiresAt) > now);
export const publicKey = (k: ApiKeyRecord): PublicApiKey => ({ id: k.id, name: k.name, prefix: k.prefix, scopes: k.scopes, createdBy: k.createdBy, createdAt: k.createdAt, expiresAt: k.expiresAt, lastUsedAt: k.lastUsedAt, revokedAt: k.revokedAt, active: active(k) });

export const listApiKeys = async (store: PlatformStore = getPlatformStore()) => (await readDoc<ApiKeyRecord[]>(DOC, [], store)).map(publicKey);

/** Create a key; the plaintext is returned once and never stored. */
export async function createApiKey(raw: unknown, by: string, store: PlatformStore = getPlatformStore()): Promise<{ key: string; record: PublicApiKey }> {
  const o = (raw ?? {}) as Record<string, unknown>;
  const name = String(o.name ?? "").trim();
  if (!name || name.length > 60) throw new ApiKeyError("Name is required (max 60 characters)");
  const scopes = Array.isArray(o.scopes) ? [...new Set(o.scopes.map(String))] : [];
  if (!scopes.length || !scopes.every((s) => (API_SCOPES as readonly string[]).includes(s))) throw new ApiKeyError(`Scopes must be one or more of ${API_SCOPES.join(", ")}`);
  let expiresAt: string | undefined;
  if (o.expiresInDays !== undefined && o.expiresInDays !== null && o.expiresInDays !== "") {
    const d = Number(o.expiresInDays);
    if (!Number.isInteger(d) || d < 1 || d > 365) throw new ApiKeyError("expiresInDays must be 1-365");
    expiresAt = new Date(Date.now() + d * 86_400_000).toISOString();
  }
  const id = randomBytes(8).toString("hex");
  const key = `slk_${id}_${randomBytes(32).toString("base64url")}`;
  const rec: ApiKeyRecord = { id, name, prefix: key.slice(0, 12), hash: sha(key), scopes: scopes as ApiScope[], createdBy: by.slice(0, 200), createdAt: new Date().toISOString(), expiresAt };
  await updateDoc<ApiKeyRecord[], void>(DOC, [], (doc) => {
    if (doc.filter((k) => active(k)).length >= MAX_KEYS) throw new ApiKeyError(`At most ${MAX_KEYS} active keys`);
    return { doc: [...doc, rec], result: undefined };
  }, store);
  return { key, record: publicKey(rec) };
}

export async function revokeApiKey(id: string, store: PlatformStore = getPlatformStore()): Promise<PublicApiKey | null> {
  return updateDoc<ApiKeyRecord[], PublicApiKey | null>(DOC, [], (doc) => {
    const k = doc.find((x) => x.id === id);
    if (!k) return { doc, result: null };
    k.revokedAt ??= new Date().toISOString();
    return { doc, result: publicKey(k) };
  }, store);
}

const lastTouch = new Map<string, number>();

/** The active key for a presented token, or null. Constant-time hash compare. */
export async function verifyApiKey(token: string | null | undefined, store: PlatformStore = getPlatformStore()): Promise<ApiKeyRecord | null> {
  const m = KEY_RE.exec(token ?? "");
  if (!m) return null;
  const k = (await readDoc<ApiKeyRecord[]>(DOC, [], store)).find((x) => x.id === m[1]);
  const presented = Buffer.from(sha(token!), "hex");
  const expected = Buffer.from(k?.hash ?? sha("x"), "hex");
  if (!timingSafeEqual(presented, expected) || !k || !active(k)) return null;
  // Record use at most once a minute per key, so reads don't become writes.
  const now = Date.now();
  if ((lastTouch.get(k.id) ?? 0) < now - 60_000) {
    lastTouch.set(k.id, now);
    await updateDoc<ApiKeyRecord[], void>(DOC, [], (doc) => {
      const x = doc.find((y) => y.id === k.id);
      if (x) x.lastUsedAt = new Date(now).toISOString();
      return { doc, result: undefined };
    }, store);
  }
  return k;
}

/** Per-key fixed window of 120 requests a minute, counted in the platform store (shared across instances on Postgres). */
export async function rateLimited(id: string, limit = 120, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<boolean> {
  return (await store.hit(`apikey:${id}`, 60_000, now)) > limit;
}
