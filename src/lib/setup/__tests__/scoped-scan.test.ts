import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runScan } from "@/lib/scan-engine/runner";
import { requestScopeKey } from "@/lib/store/scan-lock";
import { FileScanStore } from "@/lib/store";
import { coversModule, matchesFilter } from "@/lib/store/types";
import { PgScanStore } from "@/lib/store";
import { fakePgPool } from "@/lib/store/__tests__/helpers";
import type { ScanResult } from "@/lib/scan-engine/types";

const isAi = (o: { analysis: { category: string } }) => o.analysis.category === "ai-spend";

describe("module-scoped scans", () => {
  it("an LLM scan runs no AWS checks; an AWS scan collects no AI spend", async () => {
    const all = await runScan({ forceFixtures: true, regions: ["us-east-1"] });
    const llm = await runScan({ forceFixtures: true, regions: ["us-east-1"], module: "llm" });
    const aws = await runScan({ forceFixtures: true, regions: ["us-east-1"], module: "aws" });
    assert.ok(all.findings.length > 0, "fixture baseline has AWS findings");
    assert.equal(llm.module, "llm");
    assert.equal(llm.scanRun.module, "llm");
    assert.equal(llm.scope ?? "account", "account");
    assert.equal(llm.findings.length, 0, "no AWS resource findings");
    assert.ok(llm.aiSpend, "LLM scan collects AI spend");
    assert.ok(llm.opportunities.length > 0);
    assert.ok(llm.opportunities.every(isAi), "only LLM opportunities");
    assert.equal(aws.module, "aws");
    assert.equal(aws.aiSpend, undefined, "AWS scan doesn't collect AI spend");
    assert.ok(!aws.opportunities.some(isAi));
    assert.equal(aws.findings.length, all.findings.length, "AWS scan runs every AWS check");
  });

  it("AWS and LLM scans don't block each other (separate lock keys)", () => {
    assert.notEqual(requestScopeKey({ module: "aws" }), requestScopeKey({ module: "llm" }));
    assert.equal(requestScopeKey({}), requestScopeKey({ module: "all" }));
  });

  it("latest-scan filters by module (own scans + legacy combined ones)", async () => {
    assert.equal(coversModule(undefined, "aws"), true);
    assert.equal(coversModule("llm", "aws"), false);
    assert.equal(matchesFilter({ module: "llm" }, { module: "llm" }), true);
    for (const store of [new FileScanStore(null), new PgScanStore(fakePgPool().pool)]) {
      const mk = (id: string, module: string | undefined, startedAt: string) =>
        ({ module, scanRun: { id, module, status: "succeeded", startedAt, finishedAt: startedAt, mode: "fixture", scope: "account" }, scannedAt: startedAt, findings: [], opportunities: [], regions: [], summary: {} }) as unknown as ScanResult;
      await store.saveScan(mk("legacy", undefined, "2026-10-01T00:00:00Z"));
      await store.saveScan(mk("aws1", "aws", "2026-10-02T00:00:00Z"));
      await store.saveScan(mk("llm1", "llm", "2026-10-03T00:00:00Z"));
      assert.equal((await store.getLatestScan({ module: "aws" }))?.scanRun.id, "aws1");
      assert.equal((await store.getLatestScan({ module: "llm" }))?.scanRun.id, "llm1");
      assert.equal((await store.getLatestScan())?.scanRun.id, "llm1");
    }
  });
});

