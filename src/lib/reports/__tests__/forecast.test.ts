import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freshStores } from "@/lib/platform/__tests__/helpers";
import { runnerFor } from "@/lib/allocation/service";
import { forecastHistoryQuery, forecastMonthEnd, reportForecast } from "../forecast";
import { parseReport } from "../reports";

const days = (start: string, n: number, cost: (i: number, date: string) => number) =>
  Array.from({ length: n }, (_, i) => {
    const date = new Date(Date.parse(`${start}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    return { date, cost: cost(i, date) };
  });

describe("month-end forecast (pure)", () => {
  const now = new Date("2026-10-20T09:00:00Z");

  it("flat spend forecasts exactly, with a zero-width range", () => {
    // 28 complete days before today at $10/day, plus a partial today.
    const daily = [...days("2026-09-22", 28, () => 10), { date: "2026-10-20", cost: 3 }];
    const f = forecastMonthEnd(daily, "USD", now);
    assert.equal(f.available, true);
    if (!f.available) return;
    assert.equal(f.month, "2026-10");
    assert.equal(f.actualToDate, 190, "1-19 Oct complete days only");
    assert.equal(f.daily.length, 12, "20-31 Oct");
    assert.equal(f.daily[0]!.date, "2026-10-20");
    assert.equal(f.daily.at(-1)!.date, "2026-10-31");
    assert.equal(f.forecastRemaining, 120);
    assert.equal(f.monthEnd, 310);
    assert.equal(f.low, 310);
    assert.equal(f.high, 310);
    assert.match(f.basis, /190\.00 actual \(2026-10-01 to 2026-10-19\) \+ 120\.00 forecast \(2026-10-20 to 2026-10-31\)/);
  });

  it("applies day-of-week factors once 28 days of history exist", () => {
    // Weekdays $10, weekends $2 (2026-10-24/25 are Sat/Sun).
    const wk = (d: string) => [0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());
    const daily = days("2026-09-22", 28, (_i, d) => (wk(d) ? 2 : 10));
    const f = forecastMonthEnd(daily, "USD", now);
    assert.ok(f.available);
    if (!f.available) return;
    assert.equal(f.method, "weekday");
    const sat = f.daily.find((d) => d.date === "2026-10-24")!;
    const mon = f.daily.find((d) => d.date === "2026-10-26")!;
    assert.ok(Math.abs(sat.cost - 2) < 0.01, `saturday ${sat.cost}`);
    assert.ok(Math.abs(mon.cost - 10) < 0.01, `monday ${mon.cost}`);
    // 20-31 Oct: 8 weekdays, 4 weekend days (24, 25, 31 Sat... 31 is Sat) -> count exactly.
    const expected = f.daily.reduce((s, d) => s + (wk(d.date) ? 2 : 10), 0);
    assert.ok(Math.abs(f.forecastRemaining - expected) < 0.05);
  });

  it("uses a flat level with less than 28 days, and widens the range with noise", () => {
    const daily = days("2026-10-06", 14, (i) => (i % 2 ? 12 : 8));
    const f = forecastMonthEnd(daily, "USD", now);
    assert.ok(f.available);
    if (!f.available) return;
    assert.equal(f.method, "flat");
    assert.equal(f.historyDays, 14);
    assert.ok(Math.abs(f.forecastRemaining - 120) < 0.01, "mean 10/day x 12 days");
    assert.ok(f.low < f.monthEnd && f.high > f.monthEnd);
    assert.ok(Math.abs(f.monthEnd - f.low - (f.high - f.monthEnd)) < 0.02, "symmetric");
  });

  it("history starts at the first day with data; later missing days count as zero spend", () => {
    // 6-19 Oct; no rows at all on 9-12 Oct (e.g. everything was stopped).
    const daily = days("2026-10-06", 14, (i) => (i >= 3 && i <= 6 ? 0 : 14)).filter((d) => d.cost !== 0);
    const f = forecastMonthEnd(daily, "USD", now);
    assert.ok(f.available);
    if (!f.available) return;
    assert.equal(f.historyDays, 14);
    assert.ok(Math.abs(f.forecastRemaining - 10 * 12) < 0.01, "mean (10 x 14) / 14 days");
  });

  it("today's partial actual is never forecast below what's already spent", () => {
    const daily = [...days("2026-10-06", 14, () => 10), { date: "2026-10-20", cost: 25 }];
    const f = forecastMonthEnd(daily, "USD", now);
    assert.ok(f.available);
    if (!f.available) return;
    assert.equal(f.daily[0]!.cost, 25);
    assert.equal(f.forecastRemaining, 25 + 11 * 10);
  });

  it("on the 1st, last month's history still forecasts the whole new month", () => {
    const f = forecastMonthEnd(days("2026-10-04", 28, () => 5), "USD", new Date("2026-11-01T06:00:00Z"));
    assert.ok(f.available);
    if (!f.available) return;
    assert.equal(f.month, "2026-11");
    assert.equal(f.actualToDate, 0);
    assert.equal(f.daily.length, 30);
    assert.equal(f.monthEnd, 150);
    assert.match(f.basis, /no complete days yet this month/);
  });

  it("needs at least 7 complete days of history", () => {
    const f = forecastMonthEnd(days("2026-10-15", 5, () => 10), "USD", now);
    assert.equal(f.available, false);
    if (f.available) return;
    assert.match(f.reason, /7 days/);
  });

  it("history query keeps the report's filters and grouping, over complete days plus today", () => {
    const rep = parseReport({ name: "R", params: "groupBy=service&metric=amortized&filter.region=eu-west-2", range: { kind: "month-to-date" }, forecast: true }, "t", new Set(), undefined, now);
    const q = forecastHistoryQuery(rep, now);
    assert.equal(q.start, "2026-09-22");
    assert.equal(q.end, "2026-10-21");
    assert.equal(q.metric, "amortized");
    assert.deepEqual(q.filters.region, ["eu-west-2"]);
    // Early in the month the window still covers 28 days before today.
    assert.equal(forecastHistoryQuery(rep, new Date("2026-10-02T09:00:00Z")).start, "2026-09-04");
  });
});

describe("reportForecast (runner)", () => {
  const now = new Date("2026-10-20T09:00:00Z");
  const demoRun = runnerFor({ demo: true } as never);
  it("forecasts a demo report and is off unless the report asks for it", async () => {
    const { platform } = freshStores();
    const on = parseReport({ name: "R", params: "groupBy=service", range: { kind: "month-to-date" }, forecast: true }, "t", new Set(), undefined, now);
    const f = await reportForecast(on, demoRun, platform, now);
    assert.ok(f && f.available);
    if (!f || !f.available) return;
    assert.equal(f.currency, "USD");
    assert.ok(f.monthEnd > f.actualToDate);
    const off = parseReport({ name: "R", params: "groupBy=service", range: { kind: "month-to-date" } }, "t", new Set(), undefined, now);
    assert.equal(await reportForecast(off, demoRun, platform, now), undefined);
  });
  it("says why when the range doesn't include today", async () => {
    const { platform } = freshStores();
    const rep = parseReport({ name: "R", params: "groupBy=service", range: { kind: "fixed", start: "2026-01-01", end: "2026-02-01" }, forecast: true }, "t", new Set(), undefined, now);
    const f = await reportForecast(rep, demoRun, platform, now);
    assert.ok(f && !f.available);
    if (!f || f.available) return;
    assert.match(f.reason, /includes today/);
  });
  it("rejects a forecast on a last-month report", () => {
    assert.throws(() => parseReport({ name: "R", params: "groupBy=service", range: { kind: "last-month" }, forecast: true }, "t", new Set(), undefined, now), /forecast/i);
  });
});
