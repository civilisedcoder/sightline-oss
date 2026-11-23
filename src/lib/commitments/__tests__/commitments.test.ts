import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { breakEvenMonths, fetchCommitments, fixtureCommitments, mapReservationRecommendations, mapSavingsPlanRecommendations, PAYMENTS, TERMS } from "../commitments";
import { clearCommitmentCache, getCachedCommitments } from "../service";

test("break-even maths", () => {
  assert.equal(breakEvenMonths(0, 100, "ONE_YEAR"), 0);
  // U=1200, S=50, T=12: 1200 / (100 + 50) = 8
  assert.equal(breakEvenMonths(1200, 50, "ONE_YEAR"), 8);
  assert.equal(breakEvenMonths(3600, 100, "THREE_YEARS"), 18);
  assert.equal(breakEvenMonths(100, 0, "ONE_YEAR"), Infinity);
});

test("maps Savings Plans recommendations to commitment opportunities", () => {
  const opps = mapSavingsPlanRecommendations(
    { SavingsPlansPurchaseRecommendation: { LookbackPeriodInDays: "THIRTY_DAYS", SavingsPlansPurchaseRecommendationDetails: [{ AccountId: "111122223333", HourlyCommitmentToPurchase: "0.5", EstimatedMonthlySavingsAmount: "50", EstimatedSavingsPercentage: "20", EstimatedOnDemandCost: "250", UpfrontCost: "1200", CurrencyCode: "USD" }] } },
    { type: "COMPUTE_SP", term: "ONE_YEAR", payment: "PARTIAL_UPFRONT", source: "cost-explorer" }
  );
  assert.equal(opps.length, 1);
  const o = opps[0]!;
  assert.equal(o.analysis.category, "commitment");
  assert.equal(o.checkId, "sightline.commitment.savings-plan");
  assert.equal(o.economics.estimatedMonthlySaving, 50);
  assert.equal(o.commitment?.term, "ONE_YEAR");
  assert.equal(o.commitment?.payment, "PARTIAL_UPFRONT");
  assert.equal(o.commitment?.upfrontCost, 1200);
  assert.ok(o.commitment!.breakEvenMonths > 0 && o.commitment!.breakEvenMonths < 12);
  assert.match(o.recommendation.implementation ?? "", /never purchases/);
});

test("maps RI recommendations", () => {
  const opps = mapReservationRecommendations(
    { Recommendations: [{ LookbackPeriodInDays: "THIRTY_DAYS", RecommendationDetails: [{ AccountId: "111122223333", InstanceDetails: { RDSInstanceDetails: { InstanceType: "db.r6g.large", Region: "eu-west-1" } }, RecommendedNumberOfInstancesToPurchase: "2", EstimatedMonthlySavingsAmount: "80", EstimatedMonthlySavingsPercentage: "30", EstimatedMonthlyOnDemandCost: "260", UpfrontCost: "0", RecurringStandardMonthlyCost: "180", CurrencyCode: "USD" }] }] } as never,
    { service: "Amazon Relational Database Service", term: "ONE_YEAR", payment: "NO_UPFRONT", source: "cost-explorer" }
  );
  assert.equal(opps.length, 1);
  assert.equal(opps[0]!.checkId, "sightline.commitment.reserved-instance");
  assert.equal(opps[0]!.commitment?.breakEvenMonths, 0);
  assert.equal(opps[0]!.resource.region, "eu-west-1");
});

test("fixtures cover every term and payment option", () => {
  for (const t of TERMS)
    for (const p of PAYMENTS) {
      const r = fixtureCommitments(t, p);
      assert.equal(r.source, "fixture");
      assert.ok(r.opportunities.length > 0);
      for (const o of r.opportunities) {
        assert.equal(o.commitment?.term, t);
        assert.equal(o.commitment?.payment, p);
        assert.equal(o.analysis.category, "commitment");
      }
    }
});

test("fetchCommitments tolerates missing data and caches", async () => {
  let calls = 0;
  const client = {
    send: async () => {
      calls++;
      const e = new Error("no data");
      e.name = "DataUnavailableException";
      throw e;
    },
  };
  const r = await fetchCommitments({ term: "ONE_YEAR", payment: "NO_UPFRONT", client });
  assert.equal(r.opportunities.length, 0);
  assert.equal(r.warnings.length, 0);
  clearCommitmentCache();
  let fetched = 0;
  const fetcher = async () => (fetched++, r);
  await getCachedCommitments({ term: "ONE_YEAR", payment: "NO_UPFRONT", fetcher });
  await getCachedCommitments({ term: "ONE_YEAR", payment: "NO_UPFRONT", fetcher });
  assert.equal(fetched, 1);
  await getCachedCommitments({ term: "ONE_YEAR", payment: "NO_UPFRONT", fetcher, refresh: true });
  assert.equal(fetched, 2);
  assert.ok(calls > 0);
});

test("every IAM template grants the slice 2 read actions", () => {
  const actions = ["ce:GetAnomalies", "ce:GetSavingsPlansPurchaseRecommendation", "ce:GetReservationPurchaseRecommendation", "ce:GetSavingsPlansCoverage", "ce:GetReservationUtilization", "budgets:ViewBudget"];
  const files = [
    "deploy/customer-role/sightline-read-only-role.yaml",
    "deploy/in-account/cloudformation/sightline-member-role.yaml",
    "deploy/in-account/cloudformation/sightline-scanner.yaml",
    "deploy/in-account/terraform/main.tf",
    "deploy/in-account/terraform/member-role/main.tf",
    "docs/saas-customer-permissions.json",
    "docs/org-account-policy.json",
    "src/lib/setup/role-template.ts",
  ];
  for (const f of files) {
    const s = readFileSync(f, "utf8");
    for (const a of actions) assert.ok(s.includes(a), `${f} is missing ${a}`);
    assert.ok(!/savingsplans:Create|ce:Create|budgets:Modify|ec2:PurchaseReserved/.test(s), `${f} grants a purchase/write action`);
  }
});
