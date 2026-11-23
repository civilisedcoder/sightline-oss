import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { FileScanStore, setScanStoreForTests } from "@/lib/store";
import { executeAndStoreScan } from "@/lib/store/scan-service";
import { ScanInProgressError, withScanLock } from "@/lib/store/scan-lock";
import { GET as latestGET } from "@/app/api/scan/latest/route";
import { POST as scanPOST } from "@/app/api/scan/route";
import { POST as explainPOST } from "@/app/api/opportunities/[id]/explain/route";
import { resetLlmSettingsCache } from "@/lib/llm/config";
import { fixtureScan } from "./helpers";

const SECRET = "api-test-secret";
const auth = { authorization: `Bearer ${SECRET}` };

describe("scan API: latest, persistence and in-progress guard", () => {
  const saved: Record<string, string | undefined> = {};
  let store: FileScanStore;
  before(() => {
    for (const k of ["SIGHTLINE_API_SECRET", "SIGHTLINE_SCAN_RUN_STORE", "SIGHTLINE_LLM_STORE", "SIGHTLINE_LLM_PROVIDER"]) saved[k] = process.env[k];
    process.env.SIGHTLINE_API_SECRET = SECRET;
    process.env.SIGHTLINE_SCAN_RUN_STORE = "memory";
    process.env.SIGHTLINE_LLM_STORE = "memory";
    process.env.SIGHTLINE_LLM_PROVIDER = "none";
    resetLlmSettingsCache();
    store = new FileScanStore(null);
    setScanStoreForTests(store);
  });
  after(() => {
    setScanStoreForTests(undefined);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("GET /api/scan/latest requires auth and returns null before any scan", async () => {
    assert.equal((await latestGET(new Request("http://localhost/api/scan/latest"))).status, 401);
    const res = await latestGET(new Request("http://localhost/api/scan/latest", { headers: auth }));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { result: unknown; running: unknown; store: string };
    assert.equal(body.result, null);
    assert.equal(body.running, null);
    assert.equal(body.store, "memory");
    assert.equal((await latestGET(new Request("http://localhost/api/scan/latest?scope=bogus", { headers: auth }))).status, 400);
  });

  it("returns the stored run (no scan) and filters by scope", async () => {
    const r = await fixtureScan({ runId: "stored-1" });
    await store.saveScan(r);
    const res = await latestGET(new Request("http://localhost/api/scan/latest", { headers: auth }));
    const body = (await res.json()) as { result: { scanRun: { id: string }; opportunities: unknown[] } };
    assert.equal(body.result.scanRun.id, "stored-1");
    assert.equal(body.result.opportunities.length, r.opportunities.length);
    const org = await latestGET(new Request("http://localhost/api/scan/latest?scope=organization", { headers: auth }));
    assert.equal(((await org.json()) as { result: unknown }).result, null);
  });

  it("POST /api/scan persists the result", async () => {
    const res = await scanPOST(
      new Request("http://localhost/api/scan", {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ forceFixtures: true, regions: ["eu-west-1"] }),
      })
    );
    assert.equal(res.status, 200);
    const result = (await res.json()) as { scanRun: { id: string } };
    assert.equal((await store.getLatestScan())?.scanRun.id, result.scanRun.id);
  });

  it("returns 409 with the running run id when the same scope is already scanning", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const first = executeAndStoreScan(
      {},
      {
        store,
        run: async (o) => {
          await gate;
          return fixtureScan({ runId: o.runId });
        },
      }
    );
    await new Promise((r) => setImmediate(r));
    await assert.rejects(executeAndStoreScan({}, { store, run: () => fixtureScan() }), ScanInProgressError);

    const res = await scanPOST(
      new Request("http://localhost/api/scan", {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: "{}",
      })
    );
    assert.equal(res.status, 409);
    const body = (await res.json()) as { runId: string };
    assert.match(body.runId, /^[0-9a-f-]{36}$/);
    const latest = (await (await latestGET(new Request("http://localhost/api/scan/latest", { headers: auth }))).json()) as {
      running: { runId: string } | null;
    };
    assert.equal(latest.running?.runId, body.runId);

    // A different scope is not blocked.
    await executeAndStoreScan({ scope: "organization" }, { store, run: () => fixtureScan() });

    release();
    const done = await first;
    assert.equal(done.scanRun.id, body.runId, "run id reserved up front is the stored run id");
    assert.equal((await store.getRun(body.runId))?.id, body.runId);
    // Lock released after completion.
    await withScanLock("auto|active", "x", async () => undefined);
  });

  it("explain reads opportunities from the store (survives restart)", async () => {
    const r = await fixtureScan({ runId: "explain-run" });
    // An id only the store knows (never passed through the in-memory registry).
    r.opportunities[0] = { ...r.opportunities[0]!, id: "store-only-opportunity" };
    await store.saveScan(r);
    const opp = r.opportunities[0]!;
    // Provider "none": 409 means the opportunity WAS found (404 would mean not found).
    const res = await explainPOST(
      new Request(`http://localhost/api/opportunities/${encodeURIComponent(opp.id)}/explain`, { method: "POST", headers: auth }),
      { params: Promise.resolve({ id: opp.id }) }
    );
    assert.equal(res.status, 409);
    const missing = await explainPOST(
      new Request("http://localhost/api/opportunities/nope/explain", { method: "POST", headers: auth }),
      { params: Promise.resolve({ id: "never-stored-opportunity" }) }
    );
    assert.equal(missing.status, 404);
  });
});
