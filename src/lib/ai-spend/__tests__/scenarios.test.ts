import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  batchScenario,
  forecastSpend,
  modelSwapScenario,
  promptCachingScenario,
  routingScenario,
  runScenario,
} from "../scenarios";
import { BEDROCK_PRICES, cheaperSameFamily, estimateTokenCost, lookupPrice, type PriceTable } from "../pricing";
import type { ModelUsage } from "../types";

const usage = (model: string, region: string, input: number, output: number): ModelUsage => ({
  model,
  region,
  monthlyInputTokens: input,
  monthlyOutputTokens: output,
  monthlyInvocations: 1000,
});

describe("price table", () => {
  it("every entry is a sourced, dated list price", () => {
    assert.equal(BEDROCK_PRICES.kind, "list-prices");
    assert.equal(BEDROCK_PRICES.currency, "USD");
    assert.ok(BEDROCK_PRICES.models.length > 20);
    for (const m of BEDROCK_PRICES.models) {
      assert.match(m.source, /^https:\/\/(aws\.amazon\.com\/bedrock\/pricing\/?|pricing\.us-east-1\.amazonaws\.com\/offers\/v1\.0\/aws\/AmazonBedrock(FoundationModels)?\/current\/[a-z0-9-]+\/index\.json)$/, m.model);
      assert.match(m.effectiveDate, /^\d{4}-\d{2}-\d{2}$/, m.model);
      assert.ok(m.inputPer1M >= 0 && m.outputPer1M >= 0 && m.regions.length > 0, m.model);
    }
  });
  it("unknown models get no price (never invented)", () => {
    assert.equal(lookupPrice("Claude Instant", "us-east-1"), undefined);
    assert.equal(lookupPrice("Claude Sonnet 4.6", "us-east-1")?.inputPer1M, 3.3);
    assert.equal(estimateTokenCost("Some Unknown Model", "us-east-1", 1e6, 1e6), undefined);
  });
  it("matches by display name and region, with global CRIS fallback", () => {
    assert.equal(lookupPrice("mistral large 3", "us-west-2")?.inputPer1M, 0.5);
    assert.equal(lookupPrice("Ministral 14B 3.0", "eu-west-2")?.inputPer1M, 0.31);
    assert.equal(lookupPrice("Kimi 3", "us-east-1")?.cacheReadPer1M, 0.3);
    assert.equal(estimateTokenCost("Mistral Large 3", "us-east-1", 2e6, 1e6), 2.5);
  });
  it("cheaper same-family candidates are ordered by closest tier", () => {
    assert.deepEqual(
      cheaperSameFamily("Mistral Large 3", "us-east-1").map((m) => m.model),
      ["Ministral 14B 3.0", "Ministral 8B 3.0", "Ministral 3B 3.0"]
    );
    assert.deepEqual(cheaperSameFamily("Ministral 3B 3.0", "us-east-1"), []);
  });
});

describe("scenarios", () => {
  it("model swap: same tokens, list prices, monthly and annual delta", () => {
    // 1B in, 100M out: Large 3 = 500 + 150 = 650; Ministral 14B = 200 + 20 = 220
    const r = modelSwapScenario(usage("Mistral Large 3", "us-east-1", 1e9, 1e8), "Ministral 14B 3.0");
    assert.equal(r.ok, true);
    assert.equal(r.currentMonthly, 650);
    assert.equal(r.scenarioMonthly, 220);
    assert.equal(r.monthlyDelta, 430);
    assert.equal(r.annualDelta, 5160);
    assert.equal(r.savingPercent, 66.2);
    assert.equal(r.risk, "medium");
    assert.match(r.riskNote ?? "", /Quality risk/);
  });
  it("model swap refuses unpriced models", () => {
    const r = modelSwapScenario(usage("Claude Instant", "us-east-1", 1e9, 1e8), "Ministral 8B 3.0");
    assert.equal(r.ok, false);
    assert.match(r.reason ?? "", /No verified list price/);
  });
  it("routing: x% of requests to the cheaper model", () => {
    const r = routingScenario(usage("Mistral Large 3", "us-east-1", 1e9, 1e8), "Ministral 14B 3.0", 0.3);
    // 0.7*650 + 0.3*220 = 455 + 66 = 521
    assert.equal(r.scenarioMonthly, 521);
    assert.equal(r.monthlyDelta, 129);
    assert.equal(routingScenario(usage("Mistral Large 3", "us-east-1", 1e9, 1e8), "Ministral 14B 3.0", 7).scenarioMonthly, 220);
  });
  it("prompt caching uses cached-input prices only where published", () => {
    // Kimi 3 (global): 100M in, 10M out → 300 + 150 = 450. 50% hit: 150 + 15 + 150 = 315
    const r = promptCachingScenario(usage("Kimi 3", "global", 1e8, 1e7), 0.5);
    assert.equal(r.currentMonthly, 450);
    assert.equal(r.scenarioMonthly, 315);
    // plus 10% written at 3.75: 0.4*300=120, 15, 37.5, 150 → 322.5
    assert.equal(promptCachingScenario(usage("Kimi 3", "global", 1e8, 1e7), 0.5, { cacheWriteRatio: 0.1 }).scenarioMonthly, 322.5);
    assert.equal(promptCachingScenario(usage("Mistral Large 3", "us-east-1", 1e8, 1e7), 0.5).ok, false);
  });
  it("batch applies the documented 50% discount to the eligible share", () => {
    // GLM 5 us: 100M in, 10M out → 100 + 32 = 132; 40% eligible at 50% → 132 * 0.8 = 105.6
    const r = batchScenario(usage("GLM 5", "us-east-1", 1e8, 1e7), 0.4);
    assert.equal(r.scenarioMonthly, 105.6);
    assert.equal(r.monthlyDelta, 26.4);
    assert.equal(batchScenario(usage("Mistral Large 3", "us-east-1", 1e8, 1e7), 0.4).ok, false);
  });
  it("runScenario merges usage across accounts and reports missing usage", () => {
    const rows = [
      { ...usage("GLM 5", "us-east-1", 5e7, 5e6), accountId: "a" },
      { ...usage("GLM 5", "us-east-1", 5e7, 5e6), accountId: "b" },
    ];
    assert.equal(runScenario({ kind: "batch", model: "GLM 5", region: "us-east-1", eligibleShare: 0.4 }, rows).scenarioMonthly, 105.6);
    assert.equal(runScenario({ kind: "batch", model: "GLM 5", region: "eu-west-1", eligibleShare: 0.4 }, rows).ok, false);
  });
  it("custom price tables are honoured (versioned table is injectable)", () => {
    const t: PriceTable = {
      ...BEDROCK_PRICES,
      models: [
        { model: "A", provider: "x", family: "f", tier: 2, regions: ["r"], inputPer1M: 10, outputPer1M: 10, source: "s", effectiveDate: "2026-01-01" },
        { model: "B", provider: "x", family: "f", tier: 1, regions: ["r"], inputPer1M: 1, outputPer1M: 1, source: "s", effectiveDate: "2026-01-01" },
      ],
    };
    assert.equal(modelSwapScenario(usage("A", "r", 1e6, 1e6), "B", t).monthlyDelta, 18);
  });
});

describe("forecast", () => {
  const daily = Array.from({ length: 10 }, (_, i) => ({ date: `2026-09-${String(i + 1).padStart(2, "0")}`, value: 10 + i }));
  it("fits a linear trend and projects forward, labelled as a projection", () => {
    const f = forecastSpend(daily, { basisDays: 10, horizonDays: 30 })!;
    assert.equal(f.kind, "projection");
    assert.equal(f.slopePerDay, 1);
    assert.equal(f.points[0].date, "2026-09-11");
    assert.equal(f.points[0].value, 20);
    // days 20..49 → sum = 30*(20+49)/2 = 1035
    assert.equal(f.next30Days, 1035);
    assert.equal(f.annualised, 12420);
    assert.match(f.note, /Projection/);
  });
  it("applies compounding monthly growth on top", () => {
    const flat = Array.from({ length: 5 }, (_, i) => ({ date: `2026-09-0${i + 1}`, value: 10 }));
    const f = forecastSpend(flat, { monthlyGrowthRate: 0.1, horizonDays: 30 })!;
    assert.equal(f.points[29].value, 11);
  });
  it("needs at least two days and never projects negative spend", () => {
    assert.equal(forecastSpend([{ date: "2026-09-01", value: 5 }]), undefined);
    const falling = Array.from({ length: 5 }, (_, i) => ({ date: `2026-09-0${i + 1}`, value: 40 - i * 10 }));
    assert.ok(forecastSpend(falling)!.points.every((p) => p.value >= 0));
  });
});
