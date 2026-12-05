/**
 * Persistence for synced prices, in the platform store (Postgres
 * platform_config when DATABASE_URL is set, else files under .data/platform):
 *   pricing-books        the last 3 validated books (newest first), each with
 *                        version, fetched-at, source URLs and checksums
 *   pricing-active       pointer to the active version (null = bundled only)
 *   pricing-sync-status  the last 20 sync runs
 *   pricing-sync-lock    lease so only one replica syncs at a time
 */
import type { PlatformStore } from "@/lib/platform/store";
import { activePriceBook, setActivePriceBook } from "./active";
import type { PriceBook, SourceRecord } from "./types";

const BOOKS = "pricing-books";
const POINTER = "pricing-active";
const STATUS = "pricing-sync-status";
const LOCK = "pricing-sync-lock";
export const KEEP_BOOKS = 3;
const KEEP_RUNS = 20;

export type RunStatus = "ok" | "partial" | "unchanged" | "failed" | "locked" | "disabled";

export interface PriceChange {
  key: string;
  from?: number;
  to: number;
}

export interface SyncRun {
  id: string;
  trigger: "schedule" | "manual" | "cli" | "cron";
  actor?: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  status: RunStatus;
  /** Book activated by this run (absent when nothing changed or it failed). */
  activated?: string;
  /** Active version after the run. */
  activeVersion: string | null;
  sources: SourceRecord[];
  bytes: number;
  skus: number;
  changes: { changed: number; added: number; sample: PriceChange[] };
  rejected: { source: string; reasons: string[] }[];
  error?: string;
}

export interface SyncStatusDoc {
  runs: SyncRun[];
}

interface Pointer {
  version: string | null;
  at: string;
  restored?: boolean;
}

export async function loadBooks(store: PlatformStore): Promise<PriceBook[]> {
  const d = await store.getConfig<{ books?: PriceBook[] }>(BOOKS);
  return Array.isArray(d?.books) ? d!.books.filter((b) => b && b.schema === 1 && typeof b.version === "string") : [];
}

export async function activeVersion(store: PlatformStore): Promise<string | null> {
  return (await store.getConfig<Pointer>(POINTER))?.version ?? null;
}

/** Save a new book (keeping the last KEEP_BOOKS) and make it active. */
export async function saveAndActivate(store: PlatformStore, book: PriceBook, now: Date): Promise<void> {
  await store.withConfigLock(BOOKS, async (tx) => {
    const cur = (await tx.getConfig<{ books?: PriceBook[] }>(BOOKS))?.books ?? [];
    await tx.putConfig(BOOKS, { books: [book, ...cur.filter((b) => b.version !== book.version)].slice(0, KEEP_BOOKS) });
    await tx.putConfig<Pointer>(POINTER, { version: book.version, at: now.toISOString() });
  });
  setActivePriceBook(book);
  lastCheck = { at: now.getTime(), version: book.version };
}

/** Make a stored version (or null = bundled prices only) active. */
export async function restoreVersion(store: PlatformStore, version: string | null, now: Date): Promise<PriceBook | null> {
  let picked: PriceBook | null = null;
  await store.withConfigLock(BOOKS, async (tx) => {
    if (version !== null) {
      const books = (await tx.getConfig<{ books?: PriceBook[] }>(BOOKS))?.books ?? [];
      picked = books.find((b) => b.version === version) ?? null;
      if (!picked) throw Object.assign(new Error("Unknown price version"), { httpStatus: 404, configError: true });
      picked = { ...(picked as PriceBook), restoredAt: now.toISOString() };
    }
    await tx.putConfig<Pointer>(POINTER, { version, at: now.toISOString(), restored: true });
  });
  setActivePriceBook(picked);
  lastCheck = { at: now.getTime(), version };
  return picked;
}

let lastCheck: { at: number; version: string | null } | null = null;

/**
 * Load the active book from the store into the lookup layer when another
 * process (or replica) changed it. Cheap: reads the small pointer document,
 * at most once per `maxAgeMs`, and the books only when the version moved.
 */
export async function refreshActivePriceBook(store: PlatformStore, opts: { maxAgeMs?: number; now?: number } = {}): Promise<void> {
  const now = opts.now ?? Date.now();
  if (lastCheck && now - lastCheck.at < (opts.maxAgeMs ?? 60_000)) return;
  try {
    const version = await activeVersion(store);
    lastCheck = { at: now, version };
    if ((activePriceBook()?.version ?? null) === version) return;
    if (version === null) return setActivePriceBook(null);
    const book = (await loadBooks(store)).find((b) => b.version === version);
    setActivePriceBook(book ?? null);
  } catch (err) {
    // Store unavailable: keep whatever is loaded (bundled at worst).
    console.warn("[sightline] price book refresh failed:", err instanceof Error ? err.name : "error");
  }
}

/** For tests. */
export function resetPriceRefreshForTests(): void {
  lastCheck = null;
  setActivePriceBook(null);
}

export async function loadRuns(store: PlatformStore): Promise<SyncRun[]> {
  return (await store.getConfig<SyncStatusDoc>(STATUS))?.runs ?? [];
}

export async function recordRun(store: PlatformStore, run: SyncRun): Promise<void> {
  await store.withConfigLock(STATUS, async (tx) => {
    const runs = (await tx.getConfig<SyncStatusDoc>(STATUS))?.runs ?? [];
    await tx.putConfig<SyncStatusDoc>(STATUS, { runs: [run, ...runs].slice(0, KEEP_RUNS) });
  });
}

interface Lease {
  holder?: string;
  until?: number;
}

/** Take the sync lease if it is free or expired. Postgres makes this atomic across replicas. */
export async function acquireSyncLock(store: PlatformStore, holder: string, ttlMs: number, now = Date.now()): Promise<boolean> {
  return store.withConfigLock(LOCK, async (tx) => {
    const cur = await tx.getConfig<Lease>(LOCK);
    if (cur?.holder && cur.until && cur.until > now && cur.holder !== holder) return false;
    await tx.putConfig<Lease>(LOCK, { holder, until: now + ttlMs });
    return true;
  });
}

export async function releaseSyncLock(store: PlatformStore, holder: string): Promise<void> {
  await store.withConfigLock(LOCK, async (tx) => {
    const cur = await tx.getConfig<Lease>(LOCK);
    if (cur?.holder === holder) await tx.putConfig<Lease>(LOCK, {});
  });
}
