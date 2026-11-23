import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectAnomalies, DEFAULT_DETECTOR } from "../detector";

// 42 days ending Wednesday 2026-10-14. Weekday cost 100, Saturday batch 300.
const dates = Array.from({ length: 42 }, (_, i) => new Date(Date.UTC(2026, 8, 3 + i)).toISOString().slice(0, 10));
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const rows = (override: (d: string) => number | undefined = () => undefined) =>
  dates.map((d, i) => ({ date: d, group: "Batch", cost: override(d) ?? (dow(d) === 6 ? 300 : 100) + (i % 3) }));
const ctx = { dimension: "service", currency: "USD" };

describe("day-of-week baseline", () => {
  it("a regular weekly batch is not an anomaly with the seasonal baseline", () => {
    assert.equal(detectAnomalies(rows(), dates, ctx, { ...DEFAULT_DETECTOR, seasonality: "weekly", zThreshold: 2 }).length, 0);
    assert.equal(detectAnomalies(rows(), dates, ctx, { ...DEFAULT_DETECTOR, seasonality: "auto", zThreshold: 2 }).length, 0);
    assert.ok(detectAnomalies(rows(), dates, ctx, { ...DEFAULT_DETECTOR, seasonality: "none", zThreshold: 2 }).length > 0, "flat baseline flags the batch");
  });
  it("a spike on a quiet weekday is still flagged and marked seasonal", () => {
    const spikeDay = dates[dates.length - 2]!;
    const a = detectAnomalies(rows((d) => (d === spikeDay ? 260 : undefined)), dates, ctx, { ...DEFAULT_DETECTOR, seasonality: "weekly" });
    assert.equal(a.length, 1);
    assert.equal(a[0]!.date, spikeDay);
    assert.equal(a[0]!.seasonal, true);
    assert.match(a[0]!.explanation, /same-weekday/);
  });
});
