import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fixtureAttribution } from "@/lib/billing";
import {
  enrichCostOpportunities,
  findingToCostOpportunity,
} from "../../enrich-opportunities";
import {
  rankByMonthlySaving,
  summariseOpportunities,
} from "../../cost-opportunity";
import { FIXTURE_FINDINGS } from "../../fixtures";
import type { Finding } from "../../types";

describe("CostOpportunity enrichment", () => {
  const attribution = fixtureAttribution("GBP");

  it("maps cost fixture findings to opportunities with economics", () => {
    const opps = enrichCostOpportunities(FIXTURE_FINDINGS, attribution, "GBP");
    assert.ok(opps.length >= 4);
    for (const o of opps) {
      assert.equal(o.economics.currency, "GBP");
      assert.ok(o.economics.estimatedMonthlySaving > 0);
      assert.equal(
        o.economics.estimatedAnnualSaving,
        Math.round(o.economics.estimatedMonthlySaving * 12 * 100) / 100
      );
      assert.ok(o.analysis.confidence > 0 && o.analysis.confidence <= 1);
      assert.ok(o.evidence.length >= 1);
    }
  });

  it("ranks by estimatedMonthlySaving descending", () => {
    const opps = rankByMonthlySaving(
      enrichCostOpportunities(FIXTURE_FINDINGS, attribution, "GBP")
    );
    for (let i = 1; i < opps.length; i++) {
      assert.ok(
        opps[i - 1].economics.estimatedMonthlySaving >=
          opps[i].economics.estimatedMonthlySaving
      );
    }
  });

  it("summarises potential and high-confidence savings", () => {
    const opps = enrichCostOpportunities(FIXTURE_FINDINGS, attribution, "GBP");
    const summary = summariseOpportunities(opps, "GBP", 1842.5);
    assert.equal(summary.currency, "GBP");
    assert.equal(summary.monthlySpend, 1842.5);
    assert.ok(summary.potentialMonthlySaving > 0);
    assert.ok(summary.highConfidenceMonthlySaving > 0);
    assert.ok(
      summary.highConfidenceMonthlySaving <= summary.potentialMonthlySaving
    );
  });

  it("skips security findings", () => {
    const sec: Finding = FIXTURE_FINDINGS.find((f) => f.pillar === "security")!;
    assert.equal(findingToCostOpportunity(sec, attribution, "GBP"), null);
  });

  it("skips info cost notice findings", () => {
    const info = FIXTURE_FINDINGS.find(
      (f) => f.checkId === "sightline.fixture-notice"
    )!;
    assert.equal(findingToCostOpportunity(info, attribution, "GBP"), null);
  });
});
