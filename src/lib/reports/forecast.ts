/**
 * Month-end forecast for a saved report. Deterministic and explainable, the
 * same family of method as budget run-rates:
 *
 *   level   = mean of the last 14 complete days (today is partial)
 *   weekday = with 28+ days of history, each weekday's mean / the 28-day mean
 *   day     = level × weekday factor (flat when history is shorter)
 *   range   = 80% band from the spread of recent days: ±1.2816 σ √days
 *
 * History begins at the first day with any cost (a new account isn't "zero
 * spend" before it existed); later days with no rows count as zero. The
 * forecast covers today through the last day of the current UTC month, and
 * today is never forecast below what is already spent. Same filters, metric
 * and grouping as the report, so the forecast answers "where will this view
 * end the month?".
 */
import { resolveQueryVtag } from "@/lib/allocation/store";
import type { QueryRunner } from "@/lib/allocation/service";
import type { CostQuery } from "@/lib/cost-data/types";
import type { PlatformStore } from "@/lib/platform/store";
import { reportQuery, resolveRange, type SavedReport } from "./reports";

export const HISTORY_DAYS = 28;
export const LEVEL_DAYS = 14;
export const MIN_HISTORY_DAYS = 7;
const Z80 = 1.2816;
const DAY_MS = 86_400_000;

export interface ForecastDay {
  date: string;
  cost: number;
  low: number;
  high: number;
}

export type ReportForecast =
  | {
      available: true;
      currency: string;
      /** YYYY-MM (UTC). */
      month: string;
      /** Complete days of this month before today. */
      actualToDate: number;
      /** Forecast for today through month end. */
      forecastRemaining: number;
      monthEnd: number;
      /** 80% range for monthEnd. */
      low: number;
      high: number;
      daily: ForecastDay[];
      method: "weekday" | "flat";
      historyDays: number;
      basis: string;
    }
  | { available: false; reason: string };

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const utcDay = (now: Date) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
const r2 = (n: number) => Math.round(n * 100) / 100;
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

/** Same view as the report, over max(28 days, month to date) up to and including today. */
export function forecastHistoryQuery(rep: Pick<SavedReport, "params" | "range">, now = new Date()): CostQuery {
  const today = utcDay(now);
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const q = reportQuery(rep, now);
  return { ...q, start: iso(Math.min(monthStart, today - HISTORY_DAYS * DAY_MS)), end: iso(today + DAY_MS) };
}

/** Pure forecast from daily totals (any order; dates outside the window are ignored). */
export function forecastMonthEnd(daily: { date: string; cost: number }[], currency: string, now = new Date()): ReportForecast {
  const today = utcDay(now);
  const todayIso = iso(today);
  const byDate = new Map<string, number>();
  for (const d of daily) byDate.set(d.date, (byDate.get(d.date) ?? 0) + d.cost);

  const windowStart = iso(today - HISTORY_DAYS * DAY_MS);
  const firstWithData = [...byDate.keys()].filter((d) => d >= windowStart && d < todayIso).sort()[0];
  if (!firstWithData) return { available: false, reason: `Forecasts need at least ${MIN_HISTORY_DAYS} days of cost history; this view has none yet.` };
  const hist: { date: string; cost: number; dow: number }[] = [];
  for (let t = Date.parse(`${firstWithData}T00:00:00Z`); t < today; t += DAY_MS) hist.push({ date: iso(t), cost: byDate.get(iso(t)) ?? 0, dow: new Date(t).getUTCDay() });
  if (hist.length < MIN_HISTORY_DAYS) return { available: false, reason: `Forecasts need at least ${MIN_HISTORY_DAYS} days of cost history; this view has ${hist.length}.` };

  const recent = hist.slice(-LEVEL_DAYS);
  const level = mean(recent.map((h) => h.cost));
  const overall = mean(hist.map((h) => h.cost));
  const weekday = hist.length >= HISTORY_DAYS && overall > 0;
  const factor = new Array<number>(7).fill(1);
  if (weekday) for (let w = 0; w < 7; w++) factor[w] = mean(hist.filter((h) => h.dow === w).map((h) => h.cost)) / overall;
  const predict = (dow: number) => level * factor[dow]!;

  const resid = recent.map((h) => h.cost - predict(h.dow));
  const sigma = resid.length > 1 ? Math.sqrt(resid.reduce((s, r) => s + r * r, 0) / (resid.length - 1)) : 0;
  const nonNegative = hist.every((h) => h.cost >= 0);

  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const monthEndExcl = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
  let actualToDate = 0;
  for (let t = monthStart; t < today; t += DAY_MS) actualToDate += byDate.get(iso(t)) ?? 0;

  const todaySoFar = byDate.get(todayIso) ?? 0;
  const out: ForecastDay[] = [];
  for (let t = today; t < monthEndExcl; t += DAY_MS) {
    const p = predict(new Date(t).getUTCDay());
    const floor = t === today ? todaySoFar : nonNegative ? 0 : -Infinity;
    const cost = Math.max(p, t === today ? todaySoFar : -Infinity);
    out.push({ date: iso(t), cost: r2(cost), low: r2(Math.max(floor, cost - Z80 * sigma)), high: r2(Math.max(cost, cost + Z80 * sigma)) });
  }
  const remaining = out.reduce((s, d) => s + d.cost, 0);
  const band = Z80 * sigma * Math.sqrt(out.length);
  const monthEnd = actualToDate + remaining;
  const firstDay = iso(monthStart);
  const lastDay = iso(monthEndExcl - DAY_MS);
  const actualSpan = today > monthStart ? `${firstDay} to ${iso(today - DAY_MS)}` : "no complete days yet this month";
  const forecastSpan = todayIso === lastDay ? todayIso : `${todayIso} to ${lastDay}`;
  const levelText = `${recent.length}-day mean ${r2(level).toFixed(2)}/day`;
  return {
    available: true,
    currency,
    month: firstDay.slice(0, 7),
    actualToDate: r2(actualToDate),
    forecastRemaining: r2(remaining),
    monthEnd: r2(monthEnd),
    low: r2(Math.max(nonNegative ? actualToDate + Math.max(0, todaySoFar) : -Infinity, monthEnd - band)),
    high: r2(monthEnd + band),
    daily: out,
    method: weekday ? "weekday" : "flat",
    historyDays: hist.length,
    basis:
      `Month end = ${r2(actualToDate).toFixed(2)} actual (${actualSpan}) + ${r2(remaining).toFixed(2)} forecast (${forecastSpan}). ` +
      `Daily level: ${levelText}${weekday ? `, adjusted by day-of-week factors from the last ${HISTORY_DAYS} days` : ""}. ` +
      `80% range from the spread of the last ${recent.length} days (±1.28σ√days). Cost data can lag up to a day, so the most recent day may still be filling in.`,
  };
}

/** Does the report's range include today? (Forecasts only make sense for a current view.) */
export function rangeIncludesToday(rep: Pick<SavedReport, "range">, now = new Date()): boolean {
  const { start, end } = resolveRange(rep.range, now);
  const t = iso(utcDay(now));
  return start <= t && t < end;
}

/** undefined when the report doesn't ask for a forecast. Runs one extra cost query. */
export async function reportForecast(rep: SavedReport, run: QueryRunner, store: PlatformStore, now = new Date()): Promise<ReportForecast | undefined> {
  if (!rep.forecast) return undefined;
  if (!rangeIncludesToday(rep, now)) return { available: false, reason: "Forecasts need a range that includes today (month to date, last N days, or a fixed range covering today)." };
  const r = await run(await resolveQueryVtag(forecastHistoryQuery(rep, now), store));
  const totals = new Map<string, number>();
  for (const row of r.rows) totals.set(row.date, (totals.get(row.date) ?? 0) + row.cost);
  return forecastMonthEnd([...totals].map(([date, cost]) => ({ date, cost })), r.currency, now);
}
