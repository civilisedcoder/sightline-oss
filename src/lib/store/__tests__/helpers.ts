import type { PoolLike } from "@/lib/store/pg-store";
import { runScan } from "@/lib/scan-engine/runner";
import type { ScanResult } from "@/lib/scan-engine/types";

/** A real fixture ScanResult (no AWS calls). */
export async function fixtureScan(overrides: { runId?: string; startedAt?: string } = {}): Promise<ScanResult> {
  const r = await runScan({ forceFixtures: true, regions: ["eu-west-1", "us-east-1"], runId: overrides.runId });
  if (overrides.startedAt) {
    r.scanRun = { ...r.scanRun, startedAt: overrides.startedAt };
    r.scannedAt = overrides.startedAt;
  }
  return r;
}

type Row = Record<string, unknown>;

/**
 * Tiny in-memory stand-in for a pg Pool that understands exactly the SQL
 * PgScanStore and runMigrations issue. Records every statement.
 */
export function fakePgPool() {
  const tables = { scan_runs: [] as Row[], findings: [] as Row[], opportunities: [] as Row[], schema_migrations: [] as Row[] };
  const log: { text: string; params?: unknown[] }[] = [];
  const setupRows = new Map<string, unknown>();
  const norm = (t: string) => t.replace(/\s+/g, " ").trim();
  const byStarted = (a: Row, b: Row) => String(b.started_at).localeCompare(String(a.started_at));

  async function query(textRaw: string, params: unknown[] = []): Promise<{ rows: Row[] }> {
    const text = norm(textRaw);
    log.push({ text, params });
    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(text) || text.startsWith("CREATE ")) return { rows: [] };
    if (text.startsWith("-- ")) return { rows: [] };
    if (/^SELECT pg_advisory_(un)?lock\(/.test(text)) return { rows: [] };
    if (text === "SELECT name FROM schema_migrations") return { rows: tables.schema_migrations };
    if (text.startsWith("INSERT INTO setup_state")) {
      setupRows.set(`${params[0]}|${params[1]}`, JSON.parse(String(params[2])));
      return { rows: [] };
    }
    if (text.startsWith("SELECT state FROM setup_state")) {
      const v = setupRows.get(`${params[0]}|${params[1]}`);
      return { rows: v === undefined ? [] : [{ state: v }] };
    }
    if (text.startsWith("INSERT INTO schema_migrations")) {
      tables.schema_migrations.push({ name: params[0] });
      return { rows: [] };
    }
    if (text.startsWith("DELETE FROM scan_runs WHERE id = $1")) {
      tables.scan_runs = tables.scan_runs.filter((r) => !(r.id === params[0] && r.tenant_id === params[1]));
      tables.findings = tables.findings.filter((r) => r.run_id !== params[0]);
      tables.opportunities = tables.opportunities.filter((r) => r.run_id !== params[0]);
      return { rows: [] };
    }
    if (text.startsWith("DELETE FROM scan_runs WHERE tenant_id = $1 AND id NOT IN")) {
      const keep = new Set(
        tables.scan_runs.filter((r) => r.tenant_id === params[0]).sort(byStarted).slice(0, Number(params[1])).map((r) => r.id)
      );
      const gone = new Set(tables.scan_runs.filter((r) => r.tenant_id === params[0] && !keep.has(r.id)).map((r) => r.id));
      tables.scan_runs = tables.scan_runs.filter((r) => !gone.has(r.id));
      tables.findings = tables.findings.filter((r) => !gone.has(r.run_id));
      tables.opportunities = tables.opportunities.filter((r) => !gone.has(r.run_id));
      return { rows: [] };
    }
    if (text.startsWith("INSERT INTO scan_runs")) {
      const [id, tenant_id, scope, connection_id, account_id, status, mode, started_at, finished_at, run, summary] = params;
      tables.scan_runs.push({ id, tenant_id, scope, connection_id, account_id, status, mode, started_at, finished_at, run: JSON.parse(String(run)), summary: JSON.parse(String(summary)) });
      return { rows: [] };
    }
    if (text.startsWith("INSERT INTO findings")) {
      const [tenant_id, run_id, id, ordinal] = params;
      tables.findings.push({ tenant_id, run_id, id, ordinal, data: JSON.parse(String(params[9])) });
      return { rows: [] };
    }
    if (text.startsWith("INSERT INTO opportunities")) {
      const [tenant_id, run_id, id, ordinal] = params;
      tables.opportunities.push({ tenant_id, run_id, id, ordinal, monthly_saving: params[8], data: JSON.parse(String(params[11])) });
      return { rows: [] };
    }
    const sel = /^SELECT (.+?) FROM (findings|opportunities) WHERE run_id = \$1 AND tenant_id = \$2 ORDER BY ordinal$/.exec(text);
    if (sel) {
      const t = tables[sel[2] as "findings"];
      return { rows: t.filter((r) => r.run_id === params[0] && r.tenant_id === params[1]).sort((a, b) => Number(a.ordinal) - Number(b.ordinal)) };
    }
    if (/^SELECT (id, run, summary|run) FROM scan_runs WHERE id = \$1 AND tenant_id = \$2$/.test(text)) {
      return { rows: tables.scan_runs.filter((r) => r.id === params[0] && r.tenant_id === params[1]) };
    }
    if (text.startsWith("SELECT id, run, summary FROM scan_runs WHERE tenant_id = $1 AND status <> 'running'")) {
      let rows = tables.scan_runs.filter((r) => r.tenant_id === params[0] && r.status !== "running");
      let i = 1;
      if (text.includes("scope = $")) rows = rows.filter((r) => r.scope === params[i++]);
      if (text.includes("connection_id = $")) rows = rows.filter((r) => r.connection_id === params[i++]);
      if (text.includes("run->>'module'")) {
        const want = params[i++];
        rows = rows.filter((r) => {
          const m = (r.run as { module?: string })?.module ?? "all";
          return m === "all" || m === want;
        });
      }
      return { rows: rows.sort(byStarted).slice(0, 1) };
    }
    if (text.startsWith("SELECT run FROM scan_runs WHERE tenant_id = $1 ORDER BY started_at DESC LIMIT $2")) {
      return { rows: tables.scan_runs.filter((r) => r.tenant_id === params[0]).sort(byStarted).slice(0, Number(params[1])) };
    }
    if (text.startsWith("SELECT o.data FROM opportunities o JOIN scan_runs r")) {
      const runs = new Map(tables.scan_runs.map((r) => [r.id, r]));
      const rows = tables.opportunities
        .filter((o) => o.tenant_id === params[0] && o.id === params[1] && runs.has(o.run_id as string))
        .sort((a, b) => byStarted(runs.get(a.run_id as string)!, runs.get(b.run_id as string)!));
      return { rows: rows.slice(0, 1) };
    }
    throw new Error(`fakePgPool: unexpected SQL: ${text.slice(0, 120)}`);
  }
  let released = 0;
  const pool = {
    query,
    async connect() {
      return { query: (t: string, p?: unknown[]) => pool.query(t, p), release: () => void released++ };
    },
  };
  return { pool: pool as typeof pool & PoolLike, tables, log, released: () => released };
}
