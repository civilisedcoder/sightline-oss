/**
 * ScanStore selection: Postgres when DATABASE_URL is set, else file-backed
 * `.data/` (or memory with SIGHTLINE_SCAN_RUN_STORE=memory).
 */

import path from "path";
import { FileScanStore } from "./file-store";
import { PgScanStore, type PoolLike } from "./pg-store";
import type { ScanStore } from "./types";

export * from "./types";
export { FileScanStore } from "./file-store";
export { PgScanStore } from "./pg-store";
export { runMigrations } from "./migrate";

const globalKey = "__sightlineScanStore" as const;
const g = globalThis as typeof globalThis & { [globalKey]?: ScanStore };


async function createPool(url: string): Promise<PoolLike> {
  const pg = await import("pg");
  const Pool = (pg.default?.Pool ?? (pg as unknown as { Pool: typeof pg.default.Pool }).Pool);
  const ssl = process.env.SIGHTLINE_DB_SSL?.toLowerCase();
  return new Pool({
    connectionString: url,
    max: 5,
    ...(ssl === "require" || ssl === "true" ? { ssl: { rejectUnauthorized: true } } : {}),
  }) as unknown as PoolLike;
}

/** Pool proxy that creates the real pg Pool on first use. */
function lazyPool(url: string): PoolLike {
  let p: Promise<PoolLike> | null = null;
  const get = () => (p ??= createPool(url));
  return {
    async query(text, params) {
      return (await get()).query(text, params);
    },
    async connect() {
      return (await get()).connect();
    },
  } as PoolLike;
}

export function createScanStore(env: NodeJS.ProcessEnv = process.env): ScanStore {
  const url = env.DATABASE_URL?.trim();
  if (url) return new PgScanStore(lazyPool(url), env.SIGHTLINE_TENANT_ID?.trim() || undefined);
  const memory = (env.SIGHTLINE_SCAN_RUN_STORE ?? "file").toLowerCase() === "memory";
  return new FileScanStore(memory ? null : path.join(process.cwd(), ".data"));
}

export function getScanStore(): ScanStore {
  return (g[globalKey] ??= createScanStore());
}

/** Test hook. */
export function setScanStoreForTests(store: ScanStore | undefined): void {
  g[globalKey] = store;
}
