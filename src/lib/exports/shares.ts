/**
 * External dashboard share links. An admin publishes a dashboard as a frozen
 * snapshot behind an unguessable link (256-bit token, only its SHA-256 is
 * stored) that expires (1-90 days) and can be revoked or refreshed. Viewing a
 * link never runs a cost query and never exposes anything beyond the
 * snapshot: no other dashboards, no settings, no session.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { QueryRunner } from "@/lib/allocation/service";
import { ConfigError } from "@/lib/platform/config-error";
import { readDoc, updateDoc } from "@/lib/platform/docs";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { getDashboard } from "@/lib/reports/store";
import { dashboardSnapshot, type Snapshot } from "./snapshot";

export class ShareError extends ConfigError {
  constructor(
    message: string,
    /** 400 or 404; route-helpers' guarded() honours it. */
    readonly httpStatus = 400
  ) {
    super(message);
  }
}

export interface DashboardShare {
  id: string;
  dashboardId: string;
  /** SHA-256 (hex) of the link token. The token itself is shown once and never stored. */
  tokenHash: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  /** When the snapshot was last (re)generated. */
  refreshedAt: string;
  includeNotes: boolean;
  demo: boolean;
  revokedAt?: string;
  revokedBy?: string;
}

/** What the API returns about a share (no token hash). */
export type ShareView = Omit<DashboardShare, "tokenHash"> & { status: "active" | "expired" | "revoked" };

const KEY = "dashboard-shares";
const snapKey = (id: string) => `share-snap-${id}`;
export const MAX_ACTIVE_PER_DASHBOARD = 10;
export const MAX_SHARE_DAYS = 90;
export const DEFAULT_SHARE_DAYS = 30;
/** Keep revoked/expired records this long for the share list, then prune. */
const KEEP_INACTIVE_MS = 30 * 86_400_000;
/** Largest snapshot we store per share. */
export const MAX_SNAPSHOT_BYTES = 512 * 1024;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

const hashToken = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

export function shareStatus(s: DashboardShare, now = new Date()): ShareView["status"] {
  if (s.revokedAt) return "revoked";
  return Date.parse(s.expiresAt) <= now.getTime() ? "expired" : "active";
}

export function toView(s: DashboardShare, now = new Date()): ShareView {
  const { tokenHash: _omit, ...rest } = s;
  void _omit;
  return { ...rest, status: shareStatus(s, now) };
}

export function parseShareOptions(raw: unknown): { expiresInDays: number; includeNotes: boolean } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const days = r.expiresInDays === undefined ? DEFAULT_SHARE_DAYS : Number(r.expiresInDays);
  if (!Number.isInteger(days) || days < 1 || days > MAX_SHARE_DAYS) throw new ShareError(`Expiry must be 1-${MAX_SHARE_DAYS} days`);
  if (r.includeNotes !== undefined && typeof r.includeNotes !== "boolean") throw new ShareError("includeNotes must be true or false");
  return { expiresInDays: days, includeNotes: r.includeNotes === true };
}

/** Refuse to publish a snapshot with nothing in it but errors (e.g. no cost source connected yet). */
function checkPublishable(snap: Snapshot) {
  const errors = snap.sections.filter((s) => s.kind === "error");
  if (snap.sections.length && errors.length === snap.sections.length) {
    const first = errors[0]!;
    throw new ShareError(`Nothing to share: no widget on this dashboard could load (${first.kind === "error" ? first.message : ""}). Fix that first, then create the link.`);
  }
}

function checkSize(snap: Snapshot) {
  const bytes = Buffer.byteLength(JSON.stringify(snap), "utf8");
  if (bytes > MAX_SNAPSHOT_BYTES) throw new ShareError(`This dashboard is too large to share (${Math.ceil(bytes / 1024)} KB snapshot, limit ${MAX_SNAPSHOT_BYTES / 1024} KB). Use shorter report ranges or fewer widgets.`);
}

export const listAllShares = (store: PlatformStore = getPlatformStore()) => readDoc<DashboardShare[]>(KEY, [], store);

export async function listShares(dashboardId: string, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<ShareView[]> {
  return (await listAllShares(store)).filter((s) => s.dashboardId === dashboardId).map((s) => toView(s, now));
}

export async function createShare(
  dashboardId: string,
  raw: unknown,
  by: string,
  deps: { run: QueryRunner; store?: PlatformStore; now?: Date; demo?: boolean }
): Promise<{ share: ShareView; token: string }> {
  const store = deps.store ?? getPlatformStore();
  const now = deps.now ?? new Date();
  const opts = parseShareOptions(raw);
  const d = await getDashboard(dashboardId, store);
  if (!d) throw new ShareError("Dashboard not found", 404);
  const active = (await listAllShares(store)).filter((s) => s.dashboardId === dashboardId && shareStatus(s, now) === "active");
  if (active.length >= MAX_ACTIVE_PER_DASHBOARD) throw new ShareError(`At most ${MAX_ACTIVE_PER_DASHBOARD} active links per dashboard; revoke one first`);
  const snap = await dashboardSnapshot(d, deps.run, store, now, { notes: opts.includeNotes, demo: deps.demo });
  checkPublishable(snap);
  checkSize(snap);
  const token = randomBytes(32).toString("base64url");
  const share: DashboardShare = {
    id: `shr-${randomBytes(8).toString("hex")}`,
    dashboardId,
    tokenHash: hashToken(token),
    createdBy: by,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + opts.expiresInDays * 86_400_000).toISOString(),
    refreshedAt: now.toISOString(),
    includeNotes: opts.includeNotes,
    demo: snap.demo,
  };
  await store.putConfig(snapKey(share.id), snap);
  const pruned = await updateDoc<DashboardShare[], string[]>(
    KEY,
    [],
    (list) => {
      const keep = list.filter((s) => !(s.revokedAt || Date.parse(s.expiresAt) <= now.getTime()) || now.getTime() - Date.parse(s.revokedAt ?? s.expiresAt) < KEEP_INACTIVE_MS);
      const dropped = list.filter((s) => !keep.includes(s)).map((s) => s.id);
      return { doc: [...keep, share], result: dropped };
    },
    store
  );
  // Expired snapshots are wiped when pruned (revoked ones were wiped at revoke time).
  for (const id of pruned) await store.putConfig(snapKey(id), null);
  return { share: toView(share, now), token };
}

async function mutate(id: string, dashboardId: string, store: PlatformStore, fn: (s: DashboardShare) => DashboardShare): Promise<DashboardShare> {
  return updateDoc<DashboardShare[], DashboardShare>(
    KEY,
    [],
    (list) => {
      const s = list.find((x) => x.id === id && x.dashboardId === dashboardId);
      if (!s) throw new ShareError("Share link not found", 404);
      const next = fn(s);
      return { doc: list.map((x) => (x.id === id ? next : x)), result: next };
    },
    store
  );
}

export async function revokeShare(id: string, dashboardId: string, by: string, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<ShareView> {
  const s = await mutate(id, dashboardId, store, (x) => (x.revokedAt ? x : { ...x, revokedAt: now.toISOString(), revokedBy: by }));
  await store.putConfig(snapKey(id), null);
  return toView(s, now);
}

/** Regenerate the snapshot behind an active link (same URL, same expiry). */
export async function refreshShare(id: string, dashboardId: string, deps: { run: QueryRunner; store?: PlatformStore; now?: Date; demo?: boolean }): Promise<ShareView> {
  const store = deps.store ?? getPlatformStore();
  const now = deps.now ?? new Date();
  const cur = (await listAllShares(store)).find((s) => s.id === id && s.dashboardId === dashboardId);
  if (!cur) throw new ShareError("Share link not found", 404);
  if (shareStatus(cur, now) !== "active") throw new ShareError("Only active links can be refreshed; create a new link instead");
  const d = await getDashboard(dashboardId, store);
  if (!d) throw new ShareError("Dashboard not found", 404);
  const snap = await dashboardSnapshot(d, deps.run, store, now, { notes: cur.includeNotes, demo: deps.demo });
  // A failed refresh keeps the previous snapshot rather than replacing figures with errors.
  checkPublishable(snap);
  checkSize(snap);
  // Re-check under the lock: a revoke between snapshot and write wins.
  const s = await mutate(id, dashboardId, store, (x) => {
    if (shareStatus(x, now) !== "active") throw new ShareError("This link was revoked or expired while refreshing");
    return { ...x, refreshedAt: now.toISOString(), demo: snap.demo };
  });
  await store.putConfig(snapKey(id), snap);
  return toView(s, now);
}

/** Revoke every link to a dashboard (used when the dashboard is deleted). */
export async function revokeDashboardShares(dashboardId: string, by: string, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<number> {
  const ids = await updateDoc<DashboardShare[], string[]>(
    KEY,
    [],
    (list) => {
      const hit = list.filter((s) => s.dashboardId === dashboardId && !s.revokedAt).map((s) => s.id);
      return { doc: list.map((s) => (hit.includes(s.id) ? { ...s, revokedAt: now.toISOString(), revokedBy: by } : s)), result: hit };
    },
    store
  );
  for (const id of ids) await store.putConfig(snapKey(id), null);
  return ids.length;
}

/**
 * The snapshot behind a link token, or null when the token is malformed,
 * unknown, revoked, expired, or its dashboard was deleted. All failures look
 * the same to the caller.
 */
export async function resolveShare(token: string, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<{ share: ShareView; snapshot: Snapshot } | null> {
  if (!TOKEN_RE.test(token)) return null;
  const want = Buffer.from(hashToken(token), "hex");
  const share = (await listAllShares(store)).find((s) => {
    const have = Buffer.from(s.tokenHash, "hex");
    return have.length === want.length && timingSafeEqual(have, want);
  });
  if (!share || shareStatus(share, now) !== "active") return null;
  if (!(await getDashboard(share.dashboardId, store))) return null;
  const snapshot = await store.getConfig<Snapshot | null>(snapKey(share.id));
  if (!snapshot) return null;
  return { share: toView(share, now), snapshot };
}
