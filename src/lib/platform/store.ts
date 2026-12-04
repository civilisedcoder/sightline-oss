/**
 * Platform store: small JSON config documents (notifications, Jira, SSO,
 * schedule, dedupe state) and the append-only audit log.
 *  - Postgres when DATABASE_URL is set (tables from db/migrations/003_platform.sql;
 *    a trigger rejects UPDATE/DELETE on audit_log).
 *  - Otherwise files under `.data/platform/` (audit: `audit.jsonl`, opened in
 *    append mode only), or memory with SIGHTLINE_SCAN_RUN_STORE=memory.
 * Secrets inside config values must already be SecretBox-sealed.
 */
import { appendFile, mkdir, readFile, rename, writeFile } from "fs/promises";
import path from "path";
import type { PoolLike, Queryable } from "@/lib/store/pg-store";
import { runMigrations } from "@/lib/store/migrate";
import { lockedAppend } from "./chain-lock";
import { DEFAULT_TENANT_ID } from "@/lib/store/types";

export interface StoredAuditEntry {
  id: string;
  at: string;
  hash: string;
  prevHash: string;
  [k: string]: unknown;
}

export interface PlatformStore {
  readonly kind: "file" | "memory" | "postgres";
  getConfig<T>(key: string): Promise<T | undefined>;
  putConfig<T>(key: string, value: T): Promise<void>;
  appendAudit(entry: StoredAuditEntry): Promise<void>;
  /** Newest first. */
  listAudit(opts?: { limit?: number; beforeId?: string }): Promise<StoredAuditEntry[]>;
  lastAuditHash(): Promise<string | undefined>;
  /**
   * Count one hit for `key` in the current fixed window of `windowMs` and
   * return the window's count. Postgres shares the count across instances.
   */
  hit(key: string, windowMs: number, now?: Date): Promise<number>;
  /**
   * Run `fn` while holding an exclusive lock on config document `key`. Postgres
   * takes a transaction-scoped advisory lock shared by every app instance and
   * passes a `tx` bound to that transaction, so the read-modify-write is
   * atomic across instances. File/memory stores run as one instance and pass
   * themselves as `tx` (the caller serialises in-process).
   */
  withConfigLock<R>(key: string, fn: (tx: ConfigTx) => Promise<R>): Promise<R>;
}

/** Read/write access to one config document, possibly inside a lock. */
export interface ConfigTx {
  getConfig<T>(key: string): Promise<T | undefined>;
  putConfig<T>(key: string, value: T): Promise<void>;
}

const KEY_RE = /^[a-z][a-z0-9-]{0,63}$/;
function checkKey(key: string) {
  if (!KEY_RE.test(key)) throw new Error("Invalid config key");
}

export class FilePlatformStore implements PlatformStore {
  readonly kind: "file" | "memory";
  private config = new Map<string, unknown>();
  private audit: StoredAuditEntry[] = [];
  private loaded = false;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly dir: string | null) {
    this.kind = dir ? "file" : "memory";
  }

  withConfigLock<R>(_key: string, fn: (tx: ConfigTx) => Promise<R>): Promise<R> {
    return fn(this);
  }

  private async load() {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.dir) return;
    try {
      const raw = await readFile(path.join(this.dir, "audit.jsonl"), "utf8");
      for (const line of raw.split("\n")) if (line.trim()) this.audit.push(JSON.parse(line) as StoredAuditEntry);
    } catch {
      // none yet
    }
  }

  private counters = new Map<string, { start: number; n: number }>();

  /** In-process window (file and memory stores run as a single instance). */
  async hit(key: string, windowMs: number, now = new Date()) {
    const start = Math.floor(now.getTime() / windowMs) * windowMs;
    const c = this.counters.get(key);
    const next = c && c.start === start ? { start, n: c.n + 1 } : { start, n: 1 };
    this.counters.set(key, next);
    if (this.counters.size > 10_000) for (const [k, v] of this.counters) if (v.start < start) this.counters.delete(k);
    return next.n;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn);
    this.chain = p.then(
      () => undefined,
      () => undefined
    );
    return p;
  }

  async getConfig<T>(key: string): Promise<T | undefined> {
    checkKey(key);
    if (this.config.has(key)) return structuredClone(this.config.get(key)) as T;
    if (!this.dir) return undefined;
    try {
      const v = JSON.parse(await readFile(path.join(this.dir, `${key}.json`), "utf8")) as T;
      this.config.set(key, v);
      return structuredClone(v);
    } catch {
      return undefined;
    }
  }

  putConfig<T>(key: string, value: T): Promise<void> {
    checkKey(key);
    return this.serial(async () => {
      this.config.set(key, structuredClone(value));
      if (!this.dir) return;
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const file = path.join(this.dir, `${key}.json`);
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
      await rename(tmp, file);
    });
  }

  appendAudit(entry: StoredAuditEntry): Promise<void> {
    return this.serial(async () => {
      await this.load();
      this.audit.push(entry);
      if (!this.dir) return;
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await appendFile(path.join(this.dir, "audit.jsonl"), `${JSON.stringify(entry)}\n`, { mode: 0o600, flag: "a" });
    });
  }

  async listAudit(opts: { limit?: number; beforeId?: string } = {}): Promise<StoredAuditEntry[]> {
    await this.chain;
    await this.load();
    let list = [...this.audit].reverse();
    if (opts.beforeId) {
      const i = list.findIndex((e) => e.id === opts.beforeId);
      list = i >= 0 ? list.slice(i + 1) : [];
    }
    return list.slice(0, Math.min(opts.limit ?? 100, 500));
  }

  async lastAuditHash(): Promise<string | undefined> {
    await this.chain;
    await this.load();
    return this.audit[this.audit.length - 1]?.hash;
  }
}

export class PgPlatformStore implements PlatformStore {
  readonly kind = "postgres" as const;
  private ready: Promise<void> | null = null;
  constructor(
    private readonly pool: PoolLike,
    private readonly tenantId = DEFAULT_TENANT_ID
  ) {}

  private init() {
    this.ready ??= (async () => {
      const c = await this.pool.connect();
      try {
        await runMigrations(c);
      } finally {
        c.release();
      }
    })().catch((e) => {
      this.ready = null;
      throw e;
    });
    return this.ready;
  }

  private txFor(q: Queryable): ConfigTx {
    const tenantId = this.tenantId;
    return {
      async getConfig<T>(key: string) {
        checkKey(key);
        const r = await q.query<{ value: T }>("SELECT value FROM platform_config WHERE tenant_id = $1 AND key = $2", [tenantId, key]);
        return r.rows[0]?.value;
      },
      async putConfig<T>(key: string, value: T) {
        checkKey(key);
        await q.query(
          "INSERT INTO platform_config (tenant_id, key, value, updated_at) VALUES ($1, $2, $3, now()) ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
          [tenantId, key, JSON.stringify(value)]
        );
      },
    };
  }

  async getConfig<T>(key: string) {
    await this.init();
    return this.txFor(this.pool).getConfig<T>(key);
  }

  async putConfig<T>(key: string, value: T) {
    await this.init();
    return this.txFor(this.pool).putConfig<T>(key, value);
  }

  async withConfigLock<R>(key: string, fn: (tx: ConfigTx) => Promise<R>): Promise<R> {
    checkKey(key);
    await this.init();
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`sightline-config:${this.tenantId}:${key}`]);
      const r = await fn(this.txFor(c));
      await c.query("COMMIT");
      return r;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  async appendAudit(entry: StoredAuditEntry) {
    await this.init();
    // Linear across instances: insert only on the current head (see chain-lock.ts).
    await lockedAppend(
      this.pool,
      `sightline-audit:${this.tenantId}`,
      { sql: "SELECT hash FROM audit_log WHERE tenant_id = $1 ORDER BY seq DESC LIMIT 1", params: [this.tenantId] },
      { sql: "INSERT INTO audit_log (tenant_id, id, at, entry, hash) VALUES ($1, $2, $3, $4, $5)", params: [this.tenantId, entry.id, entry.at, JSON.stringify(entry), entry.hash] },
      entry.prevHash
    );
  }

  async listAudit(opts: { limit?: number; beforeId?: string } = {}) {
    await this.init();
    const limit = Math.min(opts.limit ?? 100, 500);
    const r = opts.beforeId
      ? await this.pool.query<{ entry: StoredAuditEntry }>(
          "SELECT entry FROM audit_log WHERE tenant_id = $1 AND seq < (SELECT seq FROM audit_log WHERE id = $2) ORDER BY seq DESC LIMIT $3",
          [this.tenantId, opts.beforeId, limit]
        )
      : await this.pool.query<{ entry: StoredAuditEntry }>("SELECT entry FROM audit_log WHERE tenant_id = $1 ORDER BY seq DESC LIMIT $2", [this.tenantId, limit]);
    return r.rows.map((x) => x.entry);
  }

  async hit(key: string, windowMs: number, now = new Date()) {
    await this.init();
    const start = new Date(Math.floor(now.getTime() / windowMs) * windowMs).toISOString();
    const r = await this.pool.query<{ count: number }>(
      "INSERT INTO rate_limits (tenant_id, key, window_start, count) VALUES ($1, $2, $3, 1) ON CONFLICT (tenant_id, key, window_start) DO UPDATE SET count = rate_limits.count + 1 RETURNING count",
      [this.tenantId, key.slice(0, 200), start]
    );
    // Occasionally drop windows older than a day.
    if (Math.random() < 0.01) await this.pool.query("DELETE FROM rate_limits WHERE window_start < $1", [new Date(now.getTime() - 86_400_000).toISOString()]).catch(() => undefined);
    return Number(r.rows[0]?.count ?? 1);
  }

  async lastAuditHash() {
    await this.init();
    const r = await this.pool.query<{ hash: string }>("SELECT hash FROM audit_log WHERE tenant_id = $1 ORDER BY seq DESC LIMIT 1", [this.tenantId]);
    return r.rows[0]?.hash;
  }
}

const gk = "__sightlinePlatformStore" as const;
const g = globalThis as typeof globalThis & { [gk]?: PlatformStore };

export function createPlatformStore(env: NodeJS.ProcessEnv = process.env): PlatformStore {
  const url = env.DATABASE_URL?.trim();
  if (url && env.SIGHTLINE_PLATFORM_STORE !== "memory") {
    let pool: Promise<PoolLike> | null = null;
    const get = async () =>
      (pool ??= import("pg").then((pg) => {
        const Pool = pg.default?.Pool ?? (pg as unknown as { Pool: typeof pg.default.Pool }).Pool;
        const ssl = env.SIGHTLINE_DB_SSL?.toLowerCase();
        return new Pool({ connectionString: url, max: 3, ...(ssl === "require" || ssl === "true" ? { ssl: { rejectUnauthorized: true } } : {}) }) as unknown as PoolLike;
      }));
    const lazy: PoolLike = { query: async (t, p) => (await get()).query(t, p), connect: async () => (await get()).connect() } as PoolLike;
    return new PgPlatformStore(lazy, env.SIGHTLINE_TENANT_ID?.trim() || undefined);
  }
  const memory = (env.SIGHTLINE_PLATFORM_STORE ?? env.SIGHTLINE_SCAN_RUN_STORE ?? "file").toLowerCase() === "memory";
  return new FilePlatformStore(memory ? null : path.join(process.cwd(), ".data", "platform"));
}

export function getPlatformStore(): PlatformStore {
  return (g[gk] ??= createPlatformStore());
}

export function setPlatformStoreForTests(s: PlatformStore | undefined) {
  g[gk] = s;
}
