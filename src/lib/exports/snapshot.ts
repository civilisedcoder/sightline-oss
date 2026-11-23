/**
 * Export snapshots: the numbers behind a saved report or a dashboard, frozen
 * at one moment as plain JSON. PDF exports and external share links both
 * render from a snapshot, so a shared page never runs a cost query (Cost
 * Explorer bills per request) and shows exactly what was published.
 */
import { getPolicy, resolveQueryVtag } from "@/lib/allocation/store";
import { runShowback, type QueryRunner } from "@/lib/allocation/service";
import { CostQueryError } from "@/lib/cost-data/types";
import { isConfigError } from "@/lib/platform/config-error";
import type { PlatformStore } from "@/lib/platform/store";
import { demoUnitPoints } from "@/lib/unit-costs/demo";
import { getMetric, getPoints } from "@/lib/unit-costs/store";
import { computeUnitCosts, metricKind } from "@/lib/unit-costs/unit-costs";
import { loadEe } from "@/lib/plugins/ee";
import { annotationsInRange, listAnnotations } from "@/lib/reports/annotations";
import { reportForecast } from "@/lib/reports/forecast";
import { rangeLabel, resolveRange, type Dashboard, type SavedReport } from "@/lib/reports/reports";
import { runReport } from "@/lib/reports/send";
import { getReport } from "@/lib/reports/store";

/** Groups listed in a report table; the rest are summed into "Other". */
export const TABLE_GROUPS = 15;
/** Groups drawn as chart series; the rest are one "Other" series. */
export const CHART_SERIES = 5;
export const OTHER = "Other";

export interface ReportSection {
  kind: "report";
  title: string;
  description?: string;
  rangeLabel: string;
  /** Inclusive start, exclusive end (YYYY-MM-DD). */
  start: string;
  end: string;
  metric: string;
  groupBy: string;
  currency: string;
  source: string;
  total: number;
  /** Top groups by cost plus an "Other" row; sums to total. */
  groups: { group: string; total: number }[];
  /** Daily chart: series[i][j] = cost of series i on dates[j]. */
  chart: { dates: string[]; series: { name: string; values: number[] }[] };
  forecast?: { month: string; actualToDate: number; monthEnd: number; low: number; high: number };
  notes?: { date: string; text: string }[];
  customProviders?: string[];
  /** Reconciled AI spend included in the total (LLM usage; Bedrock only via the AWS bill). */
  aiSpend?: { total: number; providers: string[] };
  warnings: string[];
}

export interface UnitCostSection {
  kind: "unit-cost";
  title: string;
  unit: string;
  start: string;
  end: string;
  currency: string;
  source: string;
  total: { cost: number; value: number; unitCost: number | null };
  monthly: { period: string; cost: number; value: number; unitCost: number | null }[];
  /** Days with cost but no metric value (left out of the unit cost). */
  missingDays: number;
  demoPoints: boolean;
  warnings: string[];
}

/** A revenue metric's widget: gross margin (revenue − the metric's scoped cost). */
export interface GrossMarginSection {
  kind: "gross-margin";
  title: string;
  start: string;
  end: string;
  currency: string;
  source: string;
  scope: string;
  total: { revenue: number; cost: number; margin: number; marginPct: number | null };
  monthly: { period: string; revenue: number; cost: number; margin: number; marginPct: number | null }[];
  missingDays: number;
  demoPoints: boolean;
  warnings: string[];
}

export interface ShowbackSection {
  kind: "showback";
  title: string;
  start: string;
  end: string;
  currency: string;
  source: string;
  vtagKey: string;
  lines: { team: string; direct: number; shared: number; total: number }[];
  unassigned: { value: string; cost: number }[];
  total: number;
  reconciled: boolean;
  warnings: string[];
}

export interface ErrorSection {
  kind: "error";
  title: string;
  message: string;
}

export type Section = ReportSection | UnitCostSection | GrossMarginSection | ShowbackSection | ErrorSection;

export interface Snapshot {
  version: 1;
  kind: "report" | "dashboard";
  title: string;
  generatedAt: string;
  /** True when any section used Sightline's sample data rather than the account's bill. */
  demo: boolean;
  sections: Section[];
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** User-facing message for a section that failed; never internals. */
function sectionError(title: string, err: unknown): ErrorSection {
  const safe = err instanceof CostQueryError || isConfigError(err);
  if (!safe) console.error("[sightline] export section failed:", err instanceof Error ? err.name : "error");
  return { kind: "error", title, message: safe ? (err as Error).message : "Could not load this item when the export was made." };
}

export async function reportSection(rep: SavedReport, run: QueryRunner, store: PlatformStore, now: Date, opts: { notes: boolean }): Promise<ReportSection> {
  const r = await runReport(rep, run, store, now);
  const ranked = [...r.groups].sort((a, b) => b.total - a.total);
  const top = ranked.slice(0, TABLE_GROUPS).map((g) => ({ group: g.group, total: r2(g.total) }));
  const rest = ranked.slice(TABLE_GROUPS).reduce((s, g) => s + g.total, 0);
  if (ranked.length > TABLE_GROUPS) top.push({ group: OTHER, total: r2(rest) });

  const seriesNames = ranked.slice(0, CHART_SERIES).map((g) => g.group);
  const idx = new Map(seriesNames.map((g, i) => [g, i]));
  const hasOther = ranked.length > CHART_SERIES;
  const dateIdx = new Map(r.dates.map((d, j) => [d, j]));
  const values = Array.from({ length: seriesNames.length + (hasOther ? 1 : 0) }, () => r.dates.map(() => 0));
  for (const row of r.rows) {
    const j = dateIdx.get(row.date);
    if (j === undefined) continue;
    const i = idx.get(row.group) ?? (hasOther ? seriesNames.length : -1);
    if (i >= 0) values[i]![j]! += row.cost;
  }
  const series = [...seriesNames, ...(hasOther ? [OTHER] : [])].map((name, i) => ({ name, values: values[i]!.map(r6) }));

  const [forecast, annotations] = await Promise.all([reportForecast(rep, run, store, now), opts.notes ? listAnnotations(rep.id, store) : Promise.resolve([])]);
  const notes = opts.notes ? annotationsInRange(annotations, r.query.start, r.query.end).map((a) => ({ date: a.date, text: a.text })) : undefined;
  return {
    kind: "report",
    title: rep.name,
    description: rep.description,
    rangeLabel: rangeLabel(rep.range),
    start: r.query.start,
    end: r.query.end,
    metric: r.query.metric,
    groupBy: r.query.groupBy2 ? `${r.query.groupBy} × ${r.query.groupBy2}` : r.query.groupBy,
    currency: r.currency,
    source: r.source,
    total: r2(r.total),
    groups: top,
    chart: { dates: r.dates, series },
    forecast: forecast?.available ? { month: forecast.month, actualToDate: forecast.actualToDate, monthEnd: forecast.monthEnd, low: forecast.low, high: forecast.high } : undefined,
    notes: notes?.length ? notes : undefined,
    customProviders: r.customProviders?.length ? r.customProviders : undefined,
    aiSpend: r.aiSpend?.providers.length ? { total: r2(r.aiSpend.total), providers: r.aiSpend.providers } : undefined,
    warnings: r.warnings,
  };
}

/** Same window as the Unit costs page: the last 30 complete UTC days. */
export function unitCostRange(now: Date) {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return { start: new Date(end.getTime() - 30 * 86_400_000).toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

async function unitCostSection(metricId: string, run: QueryRunner, store: PlatformStore, now: Date, demo: boolean): Promise<UnitCostSection | GrossMarginSection | ErrorSection> {
  const m = await getMetric(metricId, store);
  if (!m) return { kind: "error", title: "Unit cost", message: "This unit metric was deleted." };
  const { start, end } = unitCostRange(now);
  if (metricKind(m) === "revenue") {
    const ee = await loadEe();
    if (!ee) return { kind: "error", title: m.name, message: "Gross margin is part of Sightline Enterprise and not included in this build." };
    const g = await ee.grossMargin(metricId, new URLSearchParams({ start, end }), { run, demo, store });
    const pick = (p: { revenue: number; cost: number; margin: number; marginPct: number | null }) => ({ revenue: p.revenue, cost: p.cost, margin: p.margin, marginPct: p.marginPct });
    return { kind: "gross-margin", title: m.name, start, end, currency: g.currency, source: g.source, scope: g.scope.label, total: pick(g.total), monthly: g.monthly.map((x) => ({ period: x.period, ...pick(x) })), missingDays: g.missingDays.length, demoPoints: g.demoPoints, warnings: g.warnings };
  }
  const q = await resolveQueryVtag({ start, end, groupBy: "service", filters: m.scope.filters, tagKey: m.scope.tagKey, vtagId: m.scope.vtagId, metric: "unblended", limit: 100_000 }, store);
  const res = await run(q);
  const stored = await getPoints(metricId, store);
  const demoPoints = demo && !Object.keys(stored).length;
  const u = computeUnitCosts(m, res.dates, res.rows, demoPoints ? demoUnitPoints(res.dates) : stored, res.currency);
  return { kind: "unit-cost", title: m.name, unit: m.unit, start, end, currency: res.currency, source: res.source, total: u.total, monthly: u.monthly, missingDays: u.missingDays.length, demoPoints, warnings: res.warnings };
}

async function showbackSection(policyId: string, run: QueryRunner, store: PlatformStore, now: Date): Promise<ShowbackSection | ErrorSection> {
  const policy = await getPolicy(policyId, store);
  if (!policy) return { kind: "error", title: "Showback", message: "This showback policy was deleted." };
  // Same default as the Showback page: last calendar month.
  const range = resolveRange({ kind: "last-month" }, now);
  const s = await runShowback(policyId, range, run, store);
  return {
    kind: "showback",
    title: policy.name,
    start: s.start,
    end: s.end,
    currency: s.currency,
    source: s.source,
    vtagKey: s.vtagKey,
    lines: s.lines.map((l) => ({ team: l.team, direct: l.direct, shared: l.sharedTotal, total: l.total })),
    unassigned: s.unassigned,
    total: s.total,
    reconciled: s.reconciled,
    warnings: s.warnings,
  };
}

const isDemoSection = (s: Section) => ("source" in s && s.source === "fixture") || ((s.kind === "unit-cost" || s.kind === "gross-margin") && s.demoPoints);

export async function reportSnapshot(rep: SavedReport, run: QueryRunner, store: PlatformStore, now = new Date(), opts: { notes?: boolean } = {}): Promise<Snapshot> {
  const section = await reportSection(rep, run, store, now, { notes: opts.notes ?? true });
  return { version: 1, kind: "report", title: rep.name, generatedAt: now.toISOString(), demo: isDemoSection(section), sections: [section] };
}

/**
 * Snapshot every widget of a dashboard in order. One failing widget becomes
 * an error section; the rest still export.
 */
export async function dashboardSnapshot(d: Dashboard, run: QueryRunner, store: PlatformStore, now = new Date(), opts: { notes?: boolean; demo?: boolean } = {}): Promise<Snapshot> {
  const sections: Section[] = [];
  for (const w of d.widgets) {
    let title = w.kind === "report" ? "Report" : w.kind === "unit-cost" ? "Unit cost" : "Showback";
    try {
      if (w.kind === "report") {
        const rep = await getReport(w.reportId, store);
        if (rep) title = rep.name;
        sections.push(rep ? await reportSection(rep, run, store, now, { notes: opts.notes ?? true }) : { kind: "error", title, message: "This report was deleted." });
      } else if (w.kind === "unit-cost") {
        title = (await getMetric(w.metricId, store))?.name ?? title;
        sections.push(await unitCostSection(w.metricId, run, store, now, opts.demo ?? false));
      } else {
        title = (await getPolicy(w.policyId, store))?.name ?? title;
        sections.push(await showbackSection(w.policyId, run, store, now));
      }
    } catch (err) {
      sections.push(sectionError(title, err));
    }
  }
  return { version: 1, kind: "dashboard", title: d.name, generatedAt: now.toISOString(), demo: sections.some(isDemoSection), sections };
}

/** Currency for display: $, £ and € symbols, ISO code otherwise; thousands separators. */
export function formatMoney(v: number, currency: string, digits = 2): string {
  const sym = currency === "USD" ? "$" : currency === "GBP" ? "£" : currency === "EUR" ? "€" : `${currency} `;
  const abs = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${v < 0 ? "-" : ""}${sym}${abs}`;
}

/** Small unit costs keep 3 significant figures ($0.000412), like the Unit costs page. */
export function formatUnitMoney(v: number, currency: string): string {
  if (Math.abs(v) >= 1 || v === 0) return formatMoney(v, currency);
  const sym = currency === "USD" ? "$" : currency === "GBP" ? "£" : currency === "EUR" ? "€" : `${currency} `;
  return `${v < 0 ? "-" : ""}${sym}${Math.abs(v).toPrecision(3)}`;
}

export const metricLabel = (m: string) => ({ unblended: "Unblended", amortized: "Amortized", net_amortized: "Net amortized", net_unblended: "Net unblended" } as Record<string, string>)[m] ?? m;
export const sourceLabel = (s: string) => ({ cur: "CUR 2.0 (Athena)", "cost-explorer": "AWS Cost Explorer", fixture: "Sample data", custom: "Custom provider imports", ai: "AI spend (LLM usage)" } as Record<string, string>)[s] ?? s;
