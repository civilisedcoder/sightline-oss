/**
 * Hash-chained appends that stay linear across app instances: the insert
 * runs under a per-tenant transaction advisory lock and only if the chain's
 * current head is still the entry's prevHash. Otherwise it throws
 * ChainConflict and the caller rebuilds the entry on the new head.
 */
import type { PoolLike } from "@/lib/store/pg-store";

export class ChainConflict extends Error {
  constructor() {
    super("audit chain head moved");
    this.name = "ChainConflict";
  }
}

export const CHAIN_GENESIS = "0".repeat(64);

export async function lockedAppend(pool: PoolLike, lockKey: string, head: { sql: string; params: unknown[] }, insert: { sql: string; params: unknown[] }, expectedPrev: string): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [lockKey]);
    const r = await c.query<{ hash: string }>(head.sql, head.params);
    if ((r.rows[0]?.hash ?? CHAIN_GENESIS) !== expectedPrev) throw new ChainConflict();
    await c.query(insert.sql, insert.params);
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/** Build-and-append with retries on ChainConflict. */
export async function appendWithRetry<T>(build: () => Promise<T>, append: (e: T) => Promise<void>, tries = 20): Promise<T> {
  for (let i = 0; ; i++) {
    const e = await build();
    try {
      await append(e);
      return e;
    } catch (err) {
      if (!(err instanceof ChainConflict) || i >= tries - 1) throw err;
      await new Promise((r) => setTimeout(r, Math.random() * 10 * (i + 1)));
    }
  }
}
