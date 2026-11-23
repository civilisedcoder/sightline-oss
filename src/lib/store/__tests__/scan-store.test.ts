import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import { FileScanStore, PgScanStore, createScanStore, runMigrations } from "@/lib/store";
import { listMigrations } from "@/lib/store/migrate";
import { fakePgPool, fixtureScan } from "./helpers";

const t = (m: number) => new Date(Date.UTC(2026, 9, 12, 9, m)).toISOString();

describe("FileScanStore", () => {
  let dir = "";
  before(async () => {
    process.env.SIGHTLINE_SCAN_RUN_STORE = "memory";
    dir = await mkdtemp(path.join(os.tmpdir(), "sightline-scanstore-"));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("saves runs + findings + opportunities and reloads them after a restart", async () => {
    const store = new FileScanStore(dir);
    const a = await fixtureScan({ runId: "run-a", startedAt: t(1) });
    const b = await fixtureScan({ runId: "run-b", startedAt: t(2) });
    await store.saveScan(a);
    await store.saveScan(b);

    const restarted = new FileScanStore(dir);
    const latest = await restarted.getLatestScan();
    assert.equal(latest?.scanRun.id, "run-b");
    assert.equal(latest?.opportunities.length, b.opportunities.length);
    assert.equal(latest?.findings.length, b.findings.length);
    assert.deepEqual((await restarted.listRuns()).map((r) => r.id), ["run-b", "run-a"]);
    assert.equal((await restarted.getScan("run-a"))?.scanRun.id, "run-a");
    assert.equal((await restarted.getRun("run-a"))?.id, "run-a");
    const opp = b.opportunities[0]!;
    assert.equal((await restarted.findOpportunity(opp.id))?.economics.estimatedMonthlySaving, opp.economics.estimatedMonthlySaving);
    assert.equal(await restarted.getScan("../etc/passwd"), undefined);

    // scan-runs.json keeps the legacy metadata-only format.
    const meta = JSON.parse(await readFile(path.join(dir, "scan-runs.json"), "utf8"));
    assert.deepEqual(meta.runs.map((r: { id: string }) => r.id), ["run-b", "run-a"]);
    assert.equal(meta.runs[0].findings, undefined);
  });

  it("filters latest by scope / connection", async () => {
    const store = new FileScanStore(null);
    const acct = await fixtureScan({ runId: "run-acct", startedAt: t(3) });
    const org = await fixtureScan({ runId: "run-org", startedAt: t(4) });
    org.scope = "organization";
    org.scanRun = { ...org.scanRun, scope: "organization", connectionId: "conn-org" };
    org.connectionId = "conn-org";
    await store.saveScan(acct);
    await store.saveScan(org);
    assert.equal((await store.getLatestScan())?.scanRun.id, "run-org");
    assert.equal((await store.getLatestScan({ scope: "account" }))?.scanRun.id, "run-acct");
    assert.equal((await store.getLatestScan({ connectionId: "conn-org" }))?.scanRun.id, "run-org");
    assert.equal(await store.getLatestScan({ connectionId: "nope" }), undefined);
  });

  it("tolerates legacy metadata-only runs and prunes beyond 50", async () => {
    const legacyDir = await mkdtemp(path.join(os.tmpdir(), "sightline-legacy-"));
    await mkdir(legacyDir, { recursive: true });
    const legacyRun = (await fixtureScan({ runId: "legacy-1", startedAt: t(0) })).scanRun;
    await writeFile(path.join(legacyDir, "scan-runs.json"), JSON.stringify({ runs: [legacyRun] }));
    const store = new FileScanStore(legacyDir);
    assert.equal((await store.listRuns()).length, 1);
    assert.equal(await store.getLatestScan(), undefined, "no stored result for metadata-only run");
    const base = await fixtureScan();
    for (let i = 0; i < 52; i++) {
      await store.saveScan({ ...base, scanRun: { ...base.scanRun, id: `r-${i}`, startedAt: t(10 + i) } });
    }
    assert.equal((await store.listRuns(100)).length, 50);
    assert.equal((await readdir(path.join(legacyDir, "scans"))).length, 50);
    await rm(legacyDir, { recursive: true, force: true });
  });

  it("createScanStore picks postgres only when DATABASE_URL is set", () => {
    assert.equal(createScanStore({ SIGHTLINE_SCAN_RUN_STORE: "memory" } as unknown as NodeJS.ProcessEnv).kind, "memory");
    assert.equal(createScanStore({} as unknown as NodeJS.ProcessEnv).kind, "file");
    assert.equal(createScanStore({ DATABASE_URL: "postgres://u@localhost/db" } as unknown as NodeJS.ProcessEnv).kind, "postgres");
  });
});

describe("PgScanStore (fake pg client)", () => {
  it("runs migrations once, then round-trips scans", async () => {
    const { pool, tables, log, released } = fakePgPool();
    const store = new PgScanStore(pool, "default", { retainRuns: 2 });
    const a = await fixtureScan({ runId: "pg-a", startedAt: t(1) });
    const b = await fixtureScan({ runId: "pg-b", startedAt: t(2) });
    const c = await fixtureScan({ runId: "pg-c", startedAt: t(3) });
    await store.saveScan(a);
    await store.saveScan(b);
    await store.saveScan(c);
    assert.deepEqual(tables.schema_migrations.map((m) => m.name), ["001_init.sql", "002_setup_state.sql", "003_platform.sql", "004_iac.sql", "005_rate_limits.sql"]);
    assert.equal(log.filter((l) => l.text.startsWith("INSERT INTO schema_migrations")).length, 5, "each migration applied once");
    assert.equal(tables.scan_runs.length, 2, "retention keeps newest 2");
    assert.ok(tables.scan_runs.every((r) => r.tenant_id === "default"));
    assert.ok(released() >= 4, "clients released");

    const latest = await store.getLatestScan();
    assert.equal(latest?.scanRun.id, "pg-c");
    assert.deepEqual(latest?.opportunities.map((o) => o.id), c.opportunities.map((o) => o.id));
    assert.deepEqual(latest?.findings.map((f) => f.id), c.findings.map((f) => f.id));
    assert.equal(latest?.costSummary?.potentialMonthlySaving, c.costSummary?.potentialMonthlySaving);
    assert.deepEqual((await store.listRuns()).map((r) => r.id), ["pg-c", "pg-b"]);
    assert.equal(await store.getScan("pg-a"), undefined);
    assert.equal((await store.findOpportunity(c.opportunities[0]!.id))?.id, c.opportunities[0]!.id);
    assert.equal((await store.getLatestScan({ scope: "organization" })), undefined);
    // Parameterised SQL only: no user values interpolated into statements.
    assert.ok(log.every((l) => !l.text.includes("pg-c")));
  });

  it("rolls back a failed save", async () => {
    const { pool, log } = fakePgPool();
    const store = new PgScanStore(pool, "default", { migrate: false });
    const bad = await fixtureScan({ runId: "pg-bad" });
    const origQuery = pool.query;
    (pool as { query: unknown }).query = async (text: string, params?: unknown[]) => {
      if (text.includes("INSERT INTO findings")) throw new Error("boom");
      return origQuery(text, params);
    };
    await assert.rejects(store.saveScan(bad), /boom/);
    assert.ok(log.some((l) => l.text === "ROLLBACK"));
  });

  it("ships tenant-ready SQL migrations", async () => {
    const [m] = await listMigrations();
    assert.equal(m?.name, "001_init.sql");
    for (const table of ["scan_runs", "findings", "opportunities", "connections"]) {
      const re = new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(([\\s\\S]*?)\\n\\);`);
      const body = re.exec(m!.sql)?.[1] ?? "";
      assert.match(body, /tenant_id\s+TEXT NOT NULL DEFAULT 'default'/, table);
    }
    assert.match(m!.sql, /external_id_enc/);
    assert.doesNotMatch(m!.sql, /external_id\s+TEXT/);
    const applied = await runMigrations(fakePgPool().pool);
    assert.deepEqual(applied, ["001_init.sql", "002_setup_state.sql", "003_platform.sql", "004_iac.sql", "005_rate_limits.sql"]);
  });
});
