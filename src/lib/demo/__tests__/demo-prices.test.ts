import { test } from "node:test";
import assert from "node:assert/strict";
import { DEMO_RESULT } from "../index";
import { AWS_LIST_PRICES_USD_US_EAST_1 as P, FIXTURE_UNIT_COSTS, HOURS_PER_MONTH } from "../../billing/fixture-costs";
import { getSightlineCurrency } from "../../scan-engine/cost-opportunity";
import { currencySymbol } from "../../currency";

const r2 = (n: number) => Math.round(n * 100 + 1e-9) / 100;

test("demo data is in USD at us-east-1 list prices", () => {
  assert.equal(DEMO_RESULT.costSummary?.currency, "USD");
  for (const o of DEMO_RESULT.opportunities) assert.equal(o.economics.currency, "USD");
  assert.equal(FIXTURE_UNIT_COSTS["ebs-gp3-gib"], P.ebsGp3PerGBMonth);
  assert.equal(FIXTURE_UNIT_COSTS["ebs-snapshot-gib"], P.ebsSnapshotPerGBMonth);
  assert.equal(FIXTURE_UNIT_COSTS["elastic-ip"], r2(P.publicIpv4PerHour * HOURS_PER_MONTH));
  assert.equal(FIXTURE_UNIT_COSTS["nat-gateway"], r2(P.natGatewayPerHour * HOURS_PER_MONTH));
  assert.equal(FIXTURE_UNIT_COSTS["application-load-balancer"], r2(P.albPerHour * HOURS_PER_MONTH));
  const sum = DEMO_RESULT.opportunities.reduce((s, o) => s + o.economics.estimatedMonthlySaving, 0);
  assert.equal(r2(sum), DEMO_RESULT.costSummary?.potentialMonthlySaving);
  assert.ok(DEMO_RESULT.regions.every((x) => x === "us-east-1" || x === "us-west-2"));
});

test("demo evidence and UI text carry no fixture markers", () => {
  for (const o of DEMO_RESULT.opportunities) {
    for (const e of o.evidence) assert.doesNotMatch(typeof e === "string" ? e : e.summary, /\(fixture\)/);
  }
});

test("currency follows SIGHTLINE_CURRENCY with a USD default", () => {
  const saved = process.env.SIGHTLINE_CURRENCY;
  delete process.env.SIGHTLINE_CURRENCY;
  assert.equal(getSightlineCurrency(), "USD");
  process.env.SIGHTLINE_CURRENCY = "gbp";
  assert.equal(getSightlineCurrency(), "GBP");
  if (saved === undefined) delete process.env.SIGHTLINE_CURRENCY;
  else process.env.SIGHTLINE_CURRENCY = saved;
  assert.equal(currencySymbol("USD"), "$");
  assert.equal(currencySymbol("GBP"), "£");
});
