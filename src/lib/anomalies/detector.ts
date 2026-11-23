/**
 * Deterministic cost-anomaly detector over daily series (CUR or Cost
 * Explorer). Rolling baseline (mean + sample std of the previous N days) per
 * group; a day is anomalous when its excess over the baseline is material in
 * money AND in percentage AND (when the baseline varies) in z-score.
 * Pure: no AWS, no AI. Explanations are template strings over these numbers.
 */
import type { CostRow } from "@/lib/cost-data/types";

export interface DetectorOptions {
  /** Days in the rolling baseline window. */
  baselineDays: number;
  /** Minimum z-score when the baseline has variance. */
  zThreshold: number;
  /** Minimum increase over the baseline mean (0.5 = +50%). */
  pctThreshold: number;
  /** Minimum absolute excess (currency units) per day. */
  minImpact: number;
  /** Only report anomalies on the last N days (older ones are history). */
  recentDays: number;
  /**
   * Day-of-week baseline. "weekly": expected = rolling mean × that weekday's
   * factor (from the same window), z from the residuals. "auto" (default)
   * uses it when the window has ≥ 14 days and a clear weekly pattern
   * (busiest weekday ≥ 1.3× the quietest). "none": plain rolling mean.
   */
  seasonality?: "auto" | "weekly" | "none";
}

export const DEFAULT_DETECTOR: DetectorOptions = { baselineDays: 14, zThreshold: 3, pctThreshold: 0.3, minImpact: 5, recentDays: 14 };

export type AnomalySeverity = "low" | "medium" | "high";

export interface AnomalyDriver {
  group: string;
  actual: number;
  expected: number;
  delta: number;
  /** Share of the parent anomaly's excess (0-1). */
  share: number;
}

export interface CostAnomaly {
  id: string;
  source: "sightline" | "aws";
  date: string;
  endDate?: string;
  dimension: string;
  group: string;
  actual: number;
  expected: number;
  impact: number;
  pct: number | null;
  zScore: number | null;
  severity: AnomalySeverity;
  currency: string;
  drivers: AnomalyDriver[];
  driverDimension?: string;
  explanation: string;
  /** True when the expectation used the day-of-week baseline. */
  seasonal?: boolean;
  /** AWS Cost Anomaly Detection extras. */
  monitorArn?: string;
  rootCauses?: { service?: string; region?: string; account?: string; usageType?: string }[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function severityFor(impact: number): AnomalySeverity {
  return impact >= 100 ? "high" : impact >= 25 ? "medium" : "low";
}

/** Group → value per date (missing days = 0). */
export function toSeries(rows: CostRow[], dates: string[]): Map<string, number[]> {
  const idx = new Map(dates.map((d, i) => [d, i]));
  const out = new Map<string, number[]>();
  for (const r of rows) {
    const i = idx.get(r.date);
    if (i === undefined) continue;
    let s = out.get(r.group);
    if (!s) out.set(r.group, (s = new Array(dates.length).fill(0)));
    s[i]! += r.cost;
  }
  return out;
}

export function meanStd(xs: number[]): { mean: number; std: number } {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  if (xs.length < 2) return { mean, std: 0 };
  const v = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length - 1);
  return { mean, std: Math.sqrt(v) };
}

function fmt(n: number, currency: string) {
  return `${currency === "USD" ? "$" : `${currency} `}${r2(n).toFixed(2)}`;
}

export function explain(a: Pick<CostAnomaly, "dimension" | "group" | "date" | "actual" | "expected" | "pct" | "zScore" | "currency" | "drivers" | "driverDimension" | "seasonal">, baselineDays: number): string {
  const head =
    a.expected <= 0
      ? `New spend: ${a.dimension} "${a.group}" cost ${fmt(a.actual, a.currency)} on ${a.date} with no spend in the previous ${baselineDays} days.`
      : `${a.dimension} "${a.group}" cost ${fmt(a.actual, a.currency)} on ${a.date} vs a ${baselineDays}-day ${a.seasonal ? "same-weekday-adjusted " : ""}baseline of ${fmt(a.expected, a.currency)} (+${fmt(a.actual - a.expected, a.currency)}${a.pct !== null ? `, +${Math.round(a.pct * 100)}%` : ""}${a.zScore !== null ? `, z=${a.zScore.toFixed(1)}` : ""}).`;
  if (!a.drivers.length) return head;
  const parts = a.drivers.map((d) => `${d.group} +${fmt(d.delta, a.currency)} (${Math.round(d.share * 100)}%)`);
  return `${head} Main drivers by ${a.driverDimension ?? "sub-dimension"}: ${parts.join(", ")}.`;
}

const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

export interface Expectation {
  expected: number;
  std: number;
  seasonal: boolean;
}

/**
 * Expected value for the day after `window` (dates aligned with `windowDates`).
 * Weekly mode: factor[wd] = mean(window values on wd) / mean(window).
 */
export function expectation(window: number[], windowDates: string[], targetDate: string, mode: DetectorOptions["seasonality"] = "auto"): Expectation {
  const plain = meanStd(window);
  if (mode === "none" || window.length < 7 || plain.mean <= 0) return { expected: plain.mean, std: plain.std, seasonal: false };
  const sums = Array(7).fill(0) as number[];
  const counts = Array(7).fill(0) as number[];
  window.forEach((v, j) => {
    const wd = weekday(windowDates[j]!);
    sums[wd]! += v;
    counts[wd]!++;
  });
  if (counts.some((c) => c === 0)) return { expected: plain.mean, std: plain.std, seasonal: false };
  const factor = sums.map((sum, wd) => sum / counts[wd]! / plain.mean);
  const strong = Math.max(...factor) >= 1.3 * Math.max(Math.min(...factor), 1e-9);
  if (mode === "auto" && (window.length < 14 || !strong)) return { expected: plain.mean, std: plain.std, seasonal: false };
  const residuals = window.map((v, j) => v - plain.mean * factor[weekday(windowDates[j]!)]!);
  const rs = meanStd(residuals);
  return { expected: plain.mean * factor[weekday(targetDate)]!, std: Math.sqrt(rs.std ** 2 + rs.mean ** 2), seasonal: true };
}

export function detectAnomalies(
  rows: CostRow[],
  dates: string[],
  ctx: { dimension: string; currency: string },
  opts: DetectorOptions = DEFAULT_DETECTOR
): CostAnomaly[] {
  const series = toSeries(rows, dates);
  const out: CostAnomaly[] = [];
  const firstCheck = Math.max(opts.baselineDays, dates.length - opts.recentDays);
  for (const [group, s] of series) {
    for (let i = firstCheck; i < s.length; i++) {
      const x = s[i]!;
      const { expected: mean, std, seasonal } = expectation(s.slice(i - opts.baselineDays, i), dates.slice(i - opts.baselineDays, i), dates[i]!, opts.seasonality ?? "auto");
      const excess = x - mean;
      if (excess < opts.minImpact) continue;
      const pct = mean > 0 ? excess / mean : null;
      const z = std > 0 ? excess / std : null;
      if (pct !== null && pct < opts.pctThreshold) continue;
      if (z !== null && z < opts.zThreshold) continue;
      const a: CostAnomaly = {
        id: `sl-${ctx.dimension}-${group}-${dates[i]}`.replace(/[^A-Za-z0-9:._-]/g, "_"),
        source: "sightline",
        date: dates[i]!,
        dimension: ctx.dimension,
        group,
        actual: r2(x),
        expected: r2(mean),
        impact: r2(excess),
        pct: pct === null ? null : Math.round(pct * 1000) / 1000,
        zScore: z === null ? null : Math.round(z * 10) / 10,
        severity: severityFor(excess),
        currency: ctx.currency,
        drivers: [],
        explanation: "",
        ...(seasonal ? { seasonal: true } : {}),
      };
      a.explanation = explain(a, opts.baselineDays);
      out.push(a);
    }
  }
  return out.sort((a, b) => b.impact - a.impact || b.date.localeCompare(a.date));
}

/**
 * Drivers: same baseline maths one dimension down (e.g. usage types inside a
 * service) for the anomaly date; positive deltas ranked, top N with shares.
 */
export function explainDrivers(subRows: CostRow[], dates: string[], date: string, baselineDays: number, top = 3): AnomalyDriver[] {
  const i = dates.indexOf(date);
  if (i < 0) return [];
  const series = toSeries(subRows, dates);
  const ds: AnomalyDriver[] = [];
  for (const [group, s] of series) {
    const base = s.slice(Math.max(0, i - baselineDays), i);
    const expected = base.length ? base.reduce((a, b) => a + b, 0) / base.length : 0;
    const delta = s[i]! - expected;
    if (delta > 0.005) ds.push({ group, actual: r2(s[i]!), expected: r2(expected), delta: r2(delta), share: 0 });
  }
  const total = ds.reduce((a, d) => a + d.delta, 0);
  return ds
    .sort((a, b) => b.delta - a.delta)
    .slice(0, top)
    .map((d) => ({ ...d, share: total > 0 ? Math.round((d.delta / total) * 100) / 100 : 0 }));
}

/** Which dimension explains a given grouping best. */
export function driverDimensionFor(dim: string, hasCur: boolean): "usage_type" | "service" | "resource_id" | "account" {
  if (dim === "service") return "usage_type";
  if (dim === "usage_type") return hasCur ? "resource_id" : "account";
  if (dim === "resource_id") return "usage_type";
  return "service";
}
