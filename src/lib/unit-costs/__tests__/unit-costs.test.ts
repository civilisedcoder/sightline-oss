import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GetMetricDataCommand } from "@aws-sdk/client-cloudwatch";
import { freshStores } from "@/lib/platform/__tests__/helpers";
import { fetchCloudWatchDaily } from "../cloudwatch";
import { getPoints, putPoints, saveMetric } from "../store";
import { computeUnitCosts, mergePoints, parsePointsCsv, parsePointsJson, parseUnitMetric, PointsConfigError } from "../unit-costs";

describe("unit metric points", () => {
  it("CSV: optional header, separators, thousands, duplicate dates summed", () => {
    assert.deepEqual(parsePointsCsv("date,orders\n2026-10-01,\"1,200\"\n2026-10-02;5\n2026-10-01,\"10\"\n"), { "2026-10-01": 1210, "2026-10-02": 5 });
    assert.deepEqual(parsePointsCsv("2026-10-03\t7"), { "2026-10-03": 7 });
    assert.throws(() => parsePointsCsv("date,v\n2026-02-30,1"), PointsConfigError);
    assert.throws(() => parsePointsCsv("2026-10-01,-1"), /non-negative/);
    assert.throws(() => parsePointsCsv("date,v\n"), /No data/);
  });
  it("JSON and merge/replace", () => {
    const p = parsePointsJson({ points: [{ date: "2026-10-01", value: 3 }] });
    assert.deepEqual(mergePoints({ "2026-09-30": 1, "2026-10-01": 9 }, p, "merge"), { "2026-09-30": 1, "2026-10-01": 3 });
    assert.deepEqual(mergePoints({ "2026-09-30": 1 }, p, "replace"), { "2026-10-01": 3 });
    assert.throws(() => parsePointsJson({ points: [{ date: "x", value: 1 }] }), PointsConfigError);
  });
  it("metric validation", () => {
    assert.throws(() => parseUnitMetric({ name: "Orders", unit: "order", source: "cloudwatch" }, "t"), /CloudWatch|cloudwatch/);
    const m = parseUnitMetric({ name: "Requests", unit: "request", source: "cloudwatch", cloudwatch: { region: "eu-west-2", namespace: "AWS/ApplicationELB", metricName: "RequestCount", stat: "Sum", dimensions: [{ name: "LoadBalancer", value: "app/x/1" }] } }, "t");
    assert.equal(m.cloudwatch?.stat, "Sum");
  });
  it("rejects over-long fields instead of silently truncating them (exact round-trip for API/Terraform)", () => {
    const base = { name: "Orders", unit: "order", source: "api" };
    assert.equal(parseUnitMetric({ ...base, name: "n".repeat(100) }, "t").name.length, 100);
    assert.throws(() => parseUnitMetric({ ...base, name: "n".repeat(101) }, "t"), /Name/);
    assert.throws(() => parseUnitMetric({ ...base, unit: "u".repeat(41) }, "t"), /Unit/);
    assert.throws(() => parseUnitMetric({ ...base, scope: { filters: { tag: ["x"] }, tagKey: "k".repeat(129) } }, "t"), /tagKey/);
  });
  it("updating a missing metric is a 404, not a 400", async () => {
    const { platform } = freshStores();
    await assert.rejects(saveMetric({ name: "Orders", unit: "order", source: "api" }, "t", "um-missing0", platform), (e: Error & { httpStatus?: number }) => e.httpStatus === 404 && /not found/.test(e.message));
  });
  it("stores points per metric", async () => {
    const { platform } = freshStores();
    const m = await saveMetric({ name: "Orders", unit: "order", source: "csv", scope: { filters: {} } }, "t", undefined, platform);
    assert.equal(await putPoints(m.id, { "2026-10-01": 5 }, "merge", platform), 1);
    assert.equal(await putPoints(m.id, { "2026-10-02": 6 }, "merge", platform), 2);
    assert.deepEqual(await getPoints(m.id, platform), { "2026-10-01": 5, "2026-10-02": 6 });
  });
});

describe("unit cost maths", () => {
  it("cost ÷ value, only on days with a value", () => {
    const dates = ["2026-10-05", "2026-10-06", "2026-10-07"];
    const rows = [
      { date: "2026-10-05", group: "EC2", cost: 10 },
      { date: "2026-10-05", group: "RDS", cost: 10 },
      { date: "2026-10-06", group: "EC2", cost: 30 },
      { date: "2026-10-07", group: "EC2", cost: 99 },
    ];
    const r = computeUnitCosts({ id: "m", unit: "order" }, dates, rows, { "2026-10-05": 100, "2026-10-06": 0 }, "USD");
    assert.equal(r.daily[0]!.unitCost, 0.2);
    assert.equal(r.daily[1]!.unitCost, null, "zero units → no unit cost");
    assert.deepEqual(r.missingDays, ["2026-10-06", "2026-10-07"]);
    assert.equal(r.total.cost, 20, "days without units are excluded");
    assert.equal(r.total.unitCost, 0.2);
    assert.equal(r.monthly.length, 1);
  });
});

describe("CloudWatch daily values", () => {
  it("one GetMetricData per page, Period 1 day, paginates", async () => {
    const cmds: GetMetricDataCommand[] = [];
    const client = {
      async send(c: unknown) {
        cmds.push(c as GetMetricDataCommand);
        return cmds.length === 1
          ? { MetricDataResults: [{ Timestamps: [new Date("2026-10-01T00:00:00Z")], Values: [12] }], NextToken: "n" }
          : { MetricDataResults: [{ Timestamps: [new Date("2026-10-02T00:00:00Z")], Values: [NaN] }, { Timestamps: [new Date("2026-10-03T00:00:00Z")], Values: [4] }] };
      },
    };
    const p = await fetchCloudWatchDaily({ region: "eu-west-2", namespace: "AWS/ApplicationELB", metricName: "RequestCount", stat: "Sum", dimensions: [] }, { start: "2026-10-01", end: "2026-10-04" }, { client });
    assert.deepEqual(p, { "2026-10-01": 12, "2026-10-03": 4 });
    assert.equal(cmds.length, 2);
    assert.ok(cmds[0] instanceof GetMetricDataCommand);
    assert.equal(cmds[0]!.input.MetricDataQueries![0]!.MetricStat!.Period, 86400);
    assert.equal(cmds[1]!.input.NextToken, "n");
  });
});
