import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { FileScanStore, setScanStoreForTests } from "@/lib/store";
import { GET as aiGET } from "@/app/api/ai-spend/route";
import { POST as scenarioPOST } from "@/app/api/ai-spend/scenarios/route";
import { parseScenarioBody } from "../api";
import { runScan } from "@/lib/scan-engine/runner";

const SECRET = "ai-spend-test-secret";
const auth = { authorization: `Bearer ${SECRET}`, "content-type": "application/json" };
const post = (body: unknown, headers: Record<string, string> = auth) =>
  scenarioPOST(new Request("http://localhost/api/ai-spend/scenarios", { method: "POST", headers, body: JSON.stringify(body) }));

describe("AI spend API", () => {
  const saved: Record<string, string | undefined> = {};
  let store: FileScanStore;
  before(() => {
    for (const k of ["SIGHTLINE_API_SECRET", "SIGHTLINE_AI_SOURCES"]) saved[k] = process.env[k];
    process.env.SIGHTLINE_API_SECRET = SECRET;
    delete process.env.SIGHTLINE_AI_SOURCES;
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

  it("requires auth and returns null before any scan", async () => {
    assert.equal((await aiGET(new Request("http://localhost/api/ai-spend"))).status, 401);
    assert.equal((await post({ kind: "forecast" }, { "content-type": "application/json" })).status, 401);
    const body = await (await aiGET(new Request("http://localhost/api/ai-spend", { headers: auth }))).json();
    assert.equal(body.aiSpend, null);
    assert.ok(body.plannedSources.length >= 3);
    assert.equal((await post({ kind: "forecast" })).status, 404);
  });

  it("serves the stored run's AI spend (fixture scan) and ranks it with other opportunities", async () => {
    const r = await runScan({ forceFixtures: true, regions: ["us-east-1"] });
    assert.ok(r.aiSpend);
    const ai = r.opportunities.filter((o) => o.analysis.category === "ai-spend");
    assert.ok(ai.length >= 1);
    // Ranked by money with the classic opportunities.
    const savings = r.opportunities.map((o) => o.economics.estimatedMonthlySaving);
    assert.deepEqual(savings, [...savings].sort((a, b) => b - a));
    await store.saveScan(r);
    const body = await (await aiGET(new Request("http://localhost/api/ai-spend", { headers: auth }))).json();
    assert.equal(body.aiSpend.mode, "fixture");
    assert.equal(body.aiSpend.records, undefined);
    assert.ok(body.aiSpend.recordCount > 0);
    assert.equal(body.runId, r.scanRun.id);
  });

  it("POST scenarios runs deterministic what-ifs and validates input", async () => {
    const swap = await (await post({ kind: "model-swap", model: "Mistral Large 3", region: "us-east-1", toModel: "Ministral 8B 3.0" })).json();
    assert.equal(swap.scenario.ok, true);
    assert.ok(swap.scenario.monthlyDelta > 0);
    assert.equal(swap.scenario.priceBasis, "list-prices");
    const f = await (await post({ kind: "forecast", monthlyGrowthRate: 0.2 })).json();
    assert.equal(f.forecast.kind, "projection");
    assert.equal((await post({ kind: "routing", model: "Mistral Large 3", region: "us-east-1", toModel: "x", share: 2 })).status, 400);
    assert.equal((await post({ kind: "nope" })).status, 400);
  });

  it("parseScenarioBody rejects bad ratios", () => {
    assert.equal(parseScenarioBody({ kind: "prompt-caching", model: "a", region: "b", cacheHitRatio: 0.8, cacheWriteRatio: 0.5 }).ok, false);
    assert.equal(parseScenarioBody({ kind: "batch", model: "a", region: "b", eligibleShare: 0.5 }).ok, true);
    assert.equal(parseScenarioBody(null).ok, false);
  });

  it("SIGHTLINE_AI_SOURCES=off disables AI spend in scans", async () => {
    process.env.SIGHTLINE_AI_SOURCES = "off";
    try {
      const r = await runScan({ forceFixtures: true, regions: ["us-east-1"] });
      assert.equal(r.aiSpend, undefined);
      assert.ok(r.opportunities.every((o) => o.analysis.category !== "ai-spend"));
    } finally {
      delete process.env.SIGHTLINE_AI_SOURCES;
    }
  });
});
