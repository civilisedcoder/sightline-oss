import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchAwsAnomalies, mapAwsAnomaly } from "../aws";
import { detectAnomalies, driverDimensionFor, explainDrivers, meanStd, severityFor } from "../detector";
import { fixtureAwsAnomalies, parseAnomalyRequest, runAnomalyScan } from "../service";
import { fixtureIncidentLines, queryCosts, CostQueryError } from "@/lib/cost-data";

const dates = Array.from({ length: 28 }, (_, i) => new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10));
const flat = (group: string, v: number, spikeAt?: number, spike = 0) => dates.map((date, i) => ({ date, group, cost: v + (i % 3) * 0.1 + (i === spikeAt ? spike : 0) }));

test("meanStd and severity", () => {
  const m = meanStd([2, 4, 4, 4, 5, 5, 7, 9]);
  assert.equal(m.mean, 5);
  assert.ok(Math.abs(m.std - Math.sqrt(32 / 7)) < 1e-9, "sample standard deviation");
  assert.deepEqual(meanStd([3]), { mean: 3, std: 0 });
  assert.equal(severityFor(150), "high");
  assert.equal(severityFor(30), "medium");
  assert.equal(severityFor(6), "low");
});

test("detects a spike only when z, percentage and impact thresholds all pass", () => {
  const rows = [...flat("AmazonEC2", 20, 25, 40), ...flat("AmazonS3", 5, 26, 3), ...flat("AWSLambda", 1, 24, 0.9)];
  const found = detectAnomalies(rows, dates, { dimension: "service", currency: "USD" });
  assert.equal(found.length, 1, "S3 +3 is below minImpact; Lambda +0.9 too");
  const a = found[0]!;
  assert.equal(a.group, "AmazonEC2");
  assert.equal(a.date, dates[25]);
  assert.ok(a.zScore! > 3 && a.pct! > 1);
  assert.ok(a.impact > 39 && a.impact < 41);
  assert.equal(a.severity, "medium");
  assert.match(a.explanation, /AmazonEC2/);
});

test("ignores days inside the baseline window and steady growth", () => {
  const rows = dates.map((date, i) => ({ date, group: "AmazonRDS", cost: 10 + i * 0.2 }));
  assert.equal(detectAnomalies(rows, dates, { dimension: "service", currency: "USD" }).length, 0);
  const early = flat("X", 10, 3, 500);
  assert.equal(detectAnomalies(early, dates, { dimension: "service", currency: "USD" }).length, 0);
});

test("explainDrivers ranks positive deltas with shares", () => {
  const sub = [...flat("NatGateway-Bytes", 2, 25, 60), ...flat("BoxUsage", 15, 25, 20), ...flat("EBS", 3, 25, -1)];
  const d = explainDrivers(sub, dates, dates[25]!, 14);
  assert.deepEqual(d.map((x) => x.group), ["NatGateway-Bytes", "BoxUsage"]);
  assert.equal(d[0]!.share, 0.75);
  assert.deepEqual(explainDrivers(sub, dates, "1999-01-01", 14), []);
  assert.equal(driverDimensionFor("service", false), "usage_type");
  assert.equal(driverDimensionFor("usage_type", true), "resource_id");
  assert.equal(driverDimensionFor("usage_type", false), "account");
  assert.equal(driverDimensionFor("account", false), "service");
});

test("parseAnomalyRequest validates parameters", () => {
  const r = parseAnomalyRequest(new URLSearchParams("groupBy=account&z=2.5&pct=50"), new Date("2026-10-15T10:00:00Z"));
  assert.equal(r.end, "2026-10-16");
  assert.equal(r.options.zThreshold, 2.5);
  assert.equal(r.options.pctThreshold, 0.5);
  assert.throws(() => parseAnomalyRequest(new URLSearchParams("groupBy=tag")), CostQueryError);
  assert.throws(() => parseAnomalyRequest(new URLSearchParams("z=0")), CostQueryError);
  assert.throws(() => parseAnomalyRequest(new URLSearchParams("groupBy=evil")), CostQueryError);
});

test("demo data surfaces the injected NAT and GPU incidents with drivers", async () => {
  const req = parseAnomalyRequest(new URLSearchParams("groupBy=service"));
  const res = await runAnomalyScan(req, {
    hasCur: false,
    query: (q) => queryCosts(q, { demo: true, fixtureLines: fixtureIncidentLines }),
    awsAnomalies: async (_s, end) => fixtureAwsAnomalies(end),
  });
  assert.equal(res.source, "fixture");
  assert.equal(res.awsStatus, "ok");
  assert.equal(res.aws.length, 1);
  const groups = res.sightline.map((a) => a.group);
  assert.ok(groups.includes("AmazonVPC") || groups.includes("AmazonEC2"), `got ${groups.join(",")}`);
  const top = res.sightline[0]!;
  assert.ok(top.drivers.length > 0, "top anomaly has drivers");
  assert.match(top.explanation, /drivers/);
});

test("AWS anomaly failures are soft", async () => {
  const req = parseAnomalyRequest(new URLSearchParams(""));
  const res = await runAnomalyScan(req, {
    hasCur: false,
    query: (q) => queryCosts(q, { demo: true }),
    awsAnomalies: async () => {
      throw new Error("AccessDenied");
    },
  });
  assert.equal(res.awsStatus, "unavailable");
  assert.ok(res.warnings.some((w) => /ce:GetAnomalies/.test(w)));
});

test("maps and paginates ce:GetAnomalies", async () => {
  const a = mapAwsAnomaly({
    AnomalyId: "abc",
    AnomalyStartDate: "2026-10-10T00:00:00Z",
    DimensionValue: "Amazon EC2",
    RootCauses: [{ Service: "Amazon EC2", Region: "us-east-1", LinkedAccount: "111122223333", UsageType: "BoxUsage:g5.2xlarge" }],
    Impact: { TotalImpact: 120, TotalActualSpend: 150, TotalExpectedSpend: 30, TotalImpactPercentage: 400 },
  });
  assert.equal(a.id, "aws-abc");
  assert.equal(a.date, "2026-10-10");
  assert.equal(a.severity, "high");
  assert.equal(a.pct, 4);
  assert.match(a.explanation, /g5\.2xlarge/);
  const sent: unknown[] = [];
  const client = {
    send: async (cmd: unknown) => {
      sent.push(cmd);
      return sent.length === 1 ? { Anomalies: [{ AnomalyId: "1" }], NextPageToken: "t" } : { Anomalies: [{ AnomalyId: "2" }] };
    },
  };
  const all = await fetchAwsAnomalies({ start: "2026-09-01", end: "2026-10-01", client });
  assert.deepEqual(all.map((x) => x.id).sort(), ["aws-1", "aws-2"]);
});
