/**
 * Postgres ScanStore (enabled when DATABASE_URL is set). Uses `pg` lazily so
 * file-based installs never load it. Schema: db/migrations (applied on first use).
 * Findings and opportunities live in their own tables; scan_runs keeps the
 * run record and the rest of the ScanResult.
 */

import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import type { Finding, ScanResult, ScanRun } from "@/lib/scan-engine/types";
import { isSetupModuleId, type SetupModuleId, type SetupStateFor } from "@/lib/setup/state";
import { runMigrations } from "./migrate";
import { DEFAULT_TENANT_ID, MAX_STORED_RUNS, scopeOf, type ScanStore, type ScopeFilter } from "./types";

export interface Queryable {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[] }>;
}
export interface PoolLike extends Queryable {
  connect(): Promise<Queryable & { release(): void }>;
}

type Summary = Omit<ScanResult, "findings" | "opportunities" | "scanRun">;

const RUN_COLUMNS = "id, run, summary";

export class PgScanStore implements ScanStore {
  readonly kind = "postgres" as const;
  private ready: Promise<void> | null = null;

  constructor(
    private readonly pool: PoolLike,
    private readonly tenantId: string = DEFAULT_TENANT_ID,
    private readonly opts: { migrate?: boolean; retainRuns?: number } = {}
  ) {}

  private init(): Promise<void> {
    if (!this.ready) {
      this.ready = (async () => {
        if (this.opts.migrate === false) return;
        const client = await this.pool.connect();
        try {
          await runMigrations(client);
        } finally {
          client.release();
        }
      })().catch((err) => {
        this.ready = null;
        throw err;
      });
    }
    return this.ready;
  }

  async saveScan(result: ScanResult): Promise<void> {
    await this.init();
    const { findings, opportunities, scanRun: run, ...summary } = result;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM scan_runs WHERE id = $1 AND tenant_id = $2", [run.id, this.tenantId]);
      await client.query(
        `INSERT INTO scan_runs (id, tenant_id, scope, connection_id, account_id, status, mode, started_at, finished_at, run, summary)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          run.id,
          this.tenantId,
          scopeOf(result),
          result.connectionId ?? null,
          result.accountId ?? null,
          run.status,
          run.mode,
          run.startedAt,
          run.finishedAt ?? null,
          JSON.stringify(run),
          JSON.stringify(summary),
        ]
      );
      for (const [i, f] of (findings ?? []).entries()) {
        await client.query(
          `INSERT INTO findings (tenant_id, run_id, id, ordinal, check_id, severity, pillar, account_id, region, data)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (run_id, id) DO NOTHING`,
          [this.tenantId, run.id, f.id, i, f.checkId, f.severity ?? null, f.pillar ?? null, f.accountId ?? null, f.region ?? null, JSON.stringify(f)]
        );
      }
      for (const [i, o] of (opportunities ?? []).entries()) {
        await client.query(
          `INSERT INTO opportunities (tenant_id, run_id, id, ordinal, check_id, account_id, region, currency, monthly_saving, confidence, status, data)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (run_id, id) DO NOTHING`,
          [
            this.tenantId,
            run.id,
            o.id,
            i,
            o.checkId,
            o.resource?.accountId ?? null,
            o.resource?.region ?? null,
            o.economics?.currency ?? null,
            o.economics?.estimatedMonthlySaving ?? null,
            o.analysis?.confidence ?? null,
            o.status ?? null,
            JSON.stringify(o),
          ]
        );
      }
      const keep = this.opts.retainRuns ?? Number.parseInt(process.env.SIGHTLINE_DB_RETAIN_RUNS ?? "", 10);
      if (Number.isFinite(keep) && keep > 0) {
        await client.query(
          `DELETE FROM scan_runs WHERE tenant_id = $1 AND id NOT IN
             (SELECT id FROM scan_runs WHERE tenant_id = $1 ORDER BY started_at DESC LIMIT $2)`,
          [this.tenantId, keep]
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async hydrate(row: { id: string; run: unknown; summary: unknown }): Promise<ScanResult> {
    const parse = <T>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;
    const [f, o] = await Promise.all([
      this.pool.query<{ data: unknown }>(
        "SELECT data FROM findings WHERE run_id = $1 AND tenant_id = $2 ORDER BY ordinal",
        [row.id, this.tenantId]
      ),
      this.pool.query<{ data: unknown }>(
        "SELECT data FROM opportunities WHERE run_id = $1 AND tenant_id = $2 ORDER BY ordinal",
        [row.id, this.tenantId]
      ),
    ]);
    return {
      ...parse<Summary>(row.summary),
      findings: f.rows.map((r) => parse<Finding>(r.data)),
      opportunities: o.rows.map((r) => parse<CostOpportunity>(r.data)),
      scanRun: parse<ScanRun>(row.run),
    };
  }

  async getScan(runId: string): Promise<ScanResult | undefined> {
    await this.init();
    const { rows } = await this.pool.query<{ id: string; run: unknown; summary: unknown }>(
      `SELECT ${RUN_COLUMNS} FROM scan_runs WHERE id = $1 AND tenant_id = $2`,
      [runId, this.tenantId]
    );
    return rows[0] ? this.hydrate(rows[0]) : undefined;
  }

  async getLatestScan(filter: ScopeFilter = {}): Promise<ScanResult | undefined> {
    await this.init();
    const params: unknown[] = [this.tenantId];
    let where = "tenant_id = $1 AND status <> 'running'";
    if (filter.scope) {
      params.push(filter.scope);
      where += ` AND scope = $${params.length}`;
    }
    if (filter.connectionId) {
      params.push(filter.connectionId);
      where += ` AND connection_id = $${params.length}`;
    }
    if (filter.module) {
      params.push(filter.module);
      where += ` AND COALESCE(run->>'module', 'all') IN ($${params.length}, 'all')`;
    }
    const { rows } = await this.pool.query<{ id: string; run: unknown; summary: unknown }>(
      `SELECT ${RUN_COLUMNS} FROM scan_runs WHERE ${where} ORDER BY started_at DESC LIMIT 1`,
      params
    );
    return rows[0] ? this.hydrate(rows[0]) : undefined;
  }

  async getRun(runId: string): Promise<ScanRun | undefined> {
    await this.init();
    const { rows } = await this.pool.query<{ run: unknown }>(
      "SELECT run FROM scan_runs WHERE id = $1 AND tenant_id = $2",
      [runId, this.tenantId]
    );
    const r = rows[0]?.run;
    return r === undefined ? undefined : ((typeof r === "string" ? JSON.parse(r) : r) as ScanRun);
  }

  async listRuns(limit = 20): Promise<ScanRun[]> {
    await this.init();
    const n = Math.min(Math.max(1, limit), MAX_STORED_RUNS);
    const { rows } = await this.pool.query<{ run: unknown }>(
      "SELECT run FROM scan_runs WHERE tenant_id = $1 ORDER BY started_at DESC LIMIT $2",
      [this.tenantId, n]
    );
    return rows.map((r) => (typeof r.run === "string" ? JSON.parse(r.run) : r.run) as ScanRun);
  }

  async findOpportunity(id: string): Promise<CostOpportunity | undefined> {
    await this.init();
    const { rows } = await this.pool.query<{ data: unknown }>(
      `SELECT o.data FROM opportunities o JOIN scan_runs r ON r.id = o.run_id
       WHERE o.tenant_id = $1 AND o.id = $2 ORDER BY r.started_at DESC LIMIT 1`,
      [this.tenantId, id]
    );
    const d = rows[0]?.data;
    return d === undefined ? undefined : ((typeof d === "string" ? JSON.parse(d) : d) as CostOpportunity);
  }

  async getSetupState<M extends SetupModuleId>(moduleId: M): Promise<SetupStateFor<M> | undefined> {
    if (!isSetupModuleId(moduleId)) throw new Error("Unknown setup module");
    await this.init();
    const { rows } = await this.pool.query<{ state: unknown }>(
      "SELECT state FROM setup_state WHERE tenant_id = $1 AND module_id = $2",
      [this.tenantId, moduleId]
    );
    const v = rows[0]?.state;
    return v === undefined ? undefined : ((typeof v === "string" ? JSON.parse(v) : v) as SetupStateFor<M>);
  }

  async saveSetupState<M extends SetupModuleId>(moduleId: M, state: SetupStateFor<M>): Promise<void> {
    if (!isSetupModuleId(moduleId)) throw new Error("Unknown setup module");
    await this.init();
    await this.pool.query(
      `INSERT INTO setup_state (tenant_id, module_id, state, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (tenant_id, module_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()`,
      [this.tenantId, moduleId, JSON.stringify(state)]
    );
  }
}
