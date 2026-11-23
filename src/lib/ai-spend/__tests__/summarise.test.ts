import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { dedupeRecords, deriveUsage, modelFromUsageType, summariseAiSpend, withEstimate } from "../summarise";
import { emitAiSpendOpportunities, AI_SPEND_CHECK_ID } from "../opportunities";
import { fixtureAiSpend } from "../index";
import type { AiSpendRecord } from "../types";

const ce = (period: string, cost: number, model = "Mistral Large 3"): AiSpendRecord =>
  withEstimate({ source: "bedrock-cost-explorer", view: "usage", provider: "aws-bedrock", model, region: "us-east-1", accountId: "1", period, cost, currency: "USD", usageType: "u", attribution: "unattributed" });
const cw = (model: string, input: number, output: number, accountId = "1"): AiSpendRecord =>
  withEstimate({ source: "bedrock-cloudwatch", view: "usage", provider: "aws-bedrock", model, region: "us-east-1", accountId, period: "2026-09-13/2026-10-13", inputTokens: input, outputTokens: output, invocations: 10, currency: "USD", attribution: "unattributed" });

describe("dedupe and reconciliation", () => {
  it("drops exact duplicates by dedupe key, keeps distinct lines", () => {
    const a = ce("2026-10-01", 5);
    const recs = dedupeRecords([a, { ...a }, ce("2026-10-02", 5)]);
    assert.equal(recs.length, 2);
  });
  it("totals sum billed usage only (attribution/account views never double count)", () => {
    const attr = withEstimate({ ...ce("2026-10-01", 5), view: "attribution", attributionDimension: "app", attribution: { app: "x" } });
    const s = summariseAiSpend({
      records: [ce("2026-10-01", 5), ce("2026-10-01", 5), ce("2026-10-02", 7), attr, cw("Mistral Large 3", 4e6, 2e6)],
      currency: "USD",
      window: { start: "2026-09-13", end: "2026-10-13", days: 30 },
      attributionTags: ["app"],
    });
    assert.equal(s.total, 12);
    assert.equal(s.reconciliation.estimated, 5); // 4M×0.5 + 2M×1.5
    assert.equal(s.reconciliation.gap, 7);
    assert.equal(s.reconciliation.gapPercent, 58.3);
    const app = s.byAttribution[0];
    assert.equal(app.unattributedCost, 7);
    assert.equal(app.buckets.find((b) => b.key === "unattributed")?.billedCost, 7);
    assert.equal(s.byModel[0].label, "Mistral Large 3");
    assert.equal(s.byModel[0].billedCost, 12);
    assert.equal(s.byModel[0].estimatedCost, 5);
  });
  it("unpriced models are counted as unpriced tokens, not estimated", () => {
    const s = summariseAiSpend({
      records: [ce("2026-10-01", 50, "Claude Instant"), cw("Claude Instant", 1e6, 1e6)],
      currency: "USD",
      window: { start: "a", end: "b", days: 30 },
      attributionTags: [],
    });
    assert.equal(s.reconciliation.estimated, 0);
    assert.equal(s.reconciliation.unpricedTokens, 2e6);
    assert.equal(s.byModel[0].estimatedCost, undefined);
  });
  it("matches CE usage types to model names conservatively", () => {
    const names = ["Mistral Large 3", "GLM 5", "GLM 4.7 Flash"];
    assert.equal(modelFromUsageType("USE1-MistralLarge3-input-tokens", names), "Mistral Large 3");
    assert.equal(modelFromUsageType("USW2-GLM4.7Flash-output-tokens", names), "GLM 4.7 Flash");
    assert.equal(modelFromUsageType("USE1-Something", names), undefined);
  });
  it("derives monthly usage normalised to 30 days and attaches billed cost", () => {
    const u = deriveUsage([cw("Mistral Large 3", 1e6, 1e6), ce("2026-10-01", 10)], 15);
    assert.equal(u[0].monthlyInputTokens, 2e6);
    assert.equal(u[0].monthlyBilledCost, 20);
  });
});

describe("AI spend opportunities", () => {
  it("emits a same-family swap with quality risk, ranked by money", () => {
    const usage = deriveUsage([cw("Mistral Large 3", 1e9, 1e8, "111"), cw("Claude Instant", 1e9, 1e8, "111")], 30);
    const opps = emitAiSpendOpportunities(usage, { currency: "USD", lookbackDays: 30 });
    assert.equal(opps.length, 1); // Claude Instant has no verified price → no opportunity
    const o = opps[0];
    assert.equal(o.analysis.category, "ai-spend");
    assert.equal(o.checkId, AI_SPEND_CHECK_ID);
    assert.equal(o.economics.currentMonthlyCost, 650);
    assert.equal(o.economics.estimatedMonthlySaving, 430);
    assert.equal(o.economics.estimatedAnnualSaving, 5160);
    assert.match(o.recommendation.reasoning, /Quality risk/);
    assert.equal(o.resource.accountId, "111");
    assert.ok(o.evidence.length >= 3);
  });
  it("uses billed cost × list-price saving % when CE lines match (non-USD safe)", () => {
    const recs = [cw("Mistral Large 3", 1e9, 1e8), ce("2026-10-01", 100)];
    const opps = emitAiSpendOpportunities(deriveUsage(recs, 30), { currency: "GBP", lookbackDays: 30, records: recs });
    assert.equal(opps[0].economics.currency, "GBP");
    assert.equal(opps[0].economics.currentMonthlyCost, 100);
    assert.equal(opps[0].economics.estimatedMonthlySaving, 66.15);
  });
  it("skips non-USD accounts without billed lines, the cheapest tier, and tiny savings", () => {
    assert.equal(emitAiSpendOpportunities(deriveUsage([cw("Mistral Large 3", 1e9, 1e8)], 30), { currency: "GBP", lookbackDays: 30 }).length, 0);
    assert.equal(emitAiSpendOpportunities(deriveUsage([cw("Ministral 3B 3.0", 1e9, 1e8)], 30), { currency: "USD", lookbackDays: 30 }).length, 0);
    assert.equal(emitAiSpendOpportunities(deriveUsage([cw("Mistral Large 3", 1e6, 1e5)], 30), { currency: "USD", lookbackDays: 30 }).length, 0);
  });
  it("fixture AI spend is sample data with explicit unattributed share", () => {
    const r = fixtureAiSpend({ scope: "account", accounts: [{ accountId: "123456789012" }], payerAccountId: "123456789012", currency: "USD", now: new Date("2026-10-13T00:00:00Z") });
    assert.equal(r.mode, "fixture");
    assert.ok(r.summary.total > 0);
    assert.ok(r.summary.byAttribution.every((a) => a.buckets.some((b) => b.key === "unattributed")));
    assert.ok(r.opportunities.length >= 1);
    assert.ok(r.summary.forecast);
  });
});
