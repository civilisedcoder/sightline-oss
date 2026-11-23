/**
 * Saved reports (a named cost explorer view with a relative or fixed date
 * range) and dashboards (an ordered set of widgets). Reports can be emailed
 * or posted on a schedule through the existing notification channels.
 */
import { newId, VirtualTagConfigError } from "@/lib/allocation/virtual-tags";
import { parseCostQuery } from "@/lib/cost-data/validate";
import { CostQueryError, type CostDimension, type CostQuery } from "@/lib/cost-data/types";
import { filtersToExpression } from "@/lib/filter-lang";

export type ReportRange =
  | { kind: "last-days"; days: number }
  | { kind: "month-to-date" }
  | { kind: "last-month" }
  | { kind: "fixed"; start: string; end: string };

export interface ReportSchedule {
  frequency: "weekly" | "monthly";
  /** weekly: ISO weekday 1 (Mon) - 7 (Sun). */
  weekday?: number;
  /** monthly: day 1-28. */
  dayOfMonth?: number;
  channelIds: string[];
  /** Attach the report PDF on email sends (default true). Slack/Teams/webhooks stay text-only. */
  attachPdf?: boolean;
}

export interface SavedReport {
  id: string;
  name: string;
  description?: string;
  /** Cost explorer parameters without start/end (groupBy, groupBy2, metric, filters, tagKey, vtag, limit). */
  params: string;
  /**
   * Filter expression (src/lib/filter-lang), stored verbatim and ANDed with
   * params. A `filter=` sent inside params is moved here on save.
   */
  filter?: string;
  range: ReportRange;
  chart: "stacked" | "table";
  /** Optional folder for grouping in the reports list ("Finance", "Teams/Payments"). */
  folder?: string;
  /** Show a month-end forecast (see forecast.ts). Needs a range that can include today. */
  forecast?: boolean;
  schedule?: ReportSchedule;
  createdBy: string;
  updatedAt: string;
}

export type Widget = { kind: "report"; reportId: string } | { kind: "unit-cost"; metricId: string } | { kind: "showback"; policyId: string };

export interface Dashboard {
  id: string;
  name: string;
  widgets: Widget[];
  createdBy: string;
  updatedAt: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const day = (d: Date) => d.toISOString().slice(0, 10);
/** Query keys a saved report may carry. Anything else is rejected. */
const PARAM_KEYS = /^(groupBy|groupBy2|metric|tagKey|vtag|limit|filter\.[a-z_]+)$/;
export const MAX_FILTER_CHARS = 4000;

/**
 * A report's whole filter as one expression, for display: classic
 * filter.<dim> params (formatted) ANDed with the stored expression.
 */
export function reportFilterText(rep: Pick<SavedReport, "params" | "filter">): string {
  const p = new URLSearchParams(rep.params);
  const filters: Partial<Record<CostDimension, string[]>> = {};
  for (const [k, v] of p) {
    if (!k.startsWith("filter.")) continue;
    const vals = v.split(",").map((x) => x.trim()).filter(Boolean);
    if (vals.length) filters[k.slice(7) as CostDimension] = [...new Set([...(filters[k.slice(7) as CostDimension] ?? []), ...vals])];
  }
  const classic = filtersToExpression(filters, { tagKey: p.get("tagKey") ?? undefined, vtagId: p.get("vtag") ?? undefined });
  const expr = (rep.filter ?? p.get("filter") ?? "").trim();
  if (!classic) return expr;
  if (!expr) return classic;
  return `${classic} AND (${expr})`;
}

export function resolveRange(r: ReportRange, now = new Date()): { start: string; end: string } {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (r.kind === "fixed") return { start: r.start, end: r.end };
  if (r.kind === "month-to-date") {
    const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    // On the 1st, month-to-date is empty: show the 1st itself.
    return { start: day(start), end: day(new Date(Math.max(today.getTime(), start.getTime()) + 86_400_000)) };
  }
  if (r.kind === "last-month") {
    const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    return { start: day(start), end: day(end) };
  }
  const end = new Date(today.getTime() + 86_400_000);
  return { start: day(new Date(end.getTime() - r.days * 86_400_000)), end: day(end) };
}

export function rangeLabel(r: ReportRange): string {
  if (r.kind === "fixed") return `${r.start} to ${r.end}`;
  if (r.kind === "month-to-date") return "Month to date";
  if (r.kind === "last-month") return "Last month";
  return `Last ${r.days} days`;
}

/** The report's cost query for a given moment (validated by the explorer's own parser). */
export function reportQuery(rep: Pick<SavedReport, "params" | "range" | "filter">, now = new Date()): CostQuery {
  const p = new URLSearchParams(rep.params);
  if (rep.filter) p.set("filter", rep.filter);
  const { start, end } = resolveRange(rep.range, now);
  p.set("start", start);
  p.set("end", end);
  return parseCostQuery(p, now);
}

function parseRange(raw: unknown): ReportRange {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (r.kind === "month-to-date" || r.kind === "last-month") return { kind: r.kind };
  if (r.kind === "last-days") {
    const days = Number(r.days);
    if (!Number.isInteger(days) || days < 1 || days > 400) throw new VirtualTagConfigError("Range: days must be 1-400");
    return { kind: "last-days", days };
  }
  if (r.kind === "fixed") {
    const start = String(r.start ?? "");
    const end = String(r.end ?? "");
    if (!DATE_RE.test(start) || !DATE_RE.test(end)) throw new VirtualTagConfigError("Range: start and end must be YYYY-MM-DD");
    return { kind: "fixed", start, end };
  }
  throw new VirtualTagConfigError("Range kind must be last-days, month-to-date, last-month or fixed");
}

function parseSchedule(raw: unknown, channelIds: Set<string>): ReportSchedule | undefined {
  if (raw === undefined || raw === null || raw === false) return undefined;
  const s = raw as Record<string, unknown>;
  const ids = Array.isArray(s.channelIds) ? [...new Set(s.channelIds.map(String))] : [];
  if (!ids.length) throw new VirtualTagConfigError("Schedule: pick at least one notification channel");
  const bad = ids.find((id) => !channelIds.has(id));
  if (bad) throw new VirtualTagConfigError("Schedule: unknown notification channel (an admin configures channels in Admin → Notifications)");
  if (s.attachPdf !== undefined && typeof s.attachPdf !== "boolean") throw new VirtualTagConfigError("Schedule: attachPdf must be true or false");
  const attachPdf = s.attachPdf === false ? false : undefined;
  if (s.frequency === "weekly") {
    const weekday = Number(s.weekday ?? 1);
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) throw new VirtualTagConfigError("Schedule: weekday must be 1 (Mon) to 7 (Sun)");
    return { frequency: "weekly", weekday, channelIds: ids, ...(attachPdf === false ? { attachPdf: false } : {}) };
  }
  if (s.frequency === "monthly") {
    const dayOfMonth = Number(s.dayOfMonth ?? 1);
    if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 28) throw new VirtualTagConfigError("Schedule: day of month must be 1-28");
    return { frequency: "monthly", dayOfMonth, channelIds: ids, ...(attachPdf === false ? { attachPdf: false } : {}) };
  }
  throw new VirtualTagConfigError("Schedule: frequency must be weekly or monthly");
}

/** Letters, digits, spaces and - _ . & / ( ); at most 3 levels separated by "/". */
const FOLDER_RE = /^[\p{L}\p{N} _.&()-]+$/u;

export function parseFolder(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") throw new VirtualTagConfigError("Folder must be text");
  const parts = raw.split("/").map((p) => p.trim().replace(/\s+/g, " "));
  if (parts.every((p) => !p)) return undefined;
  if (parts.some((p) => !p)) throw new VirtualTagConfigError("Folder: empty level (check for a leading, trailing or doubled /)");
  if (parts.length > 3) throw new VirtualTagConfigError("Folder: at most 3 levels");
  const folder = parts.join("/");
  if (folder.length > 80) throw new VirtualTagConfigError("Folder: at most 80 characters");
  if (!parts.every((p) => FOLDER_RE.test(p))) throw new VirtualTagConfigError("Folder: letters, numbers, spaces and - _ . & ( ) only, with / between levels");
  return folder;
}

export function parseReport(raw: unknown, by: string, channelIds: Set<string>, existing?: SavedReport, now = new Date()): SavedReport {
  if (!raw || typeof raw !== "object") throw new VirtualTagConfigError("Body must be an object");
  const r = raw as Record<string, unknown>;
  const name = String(r.name ?? "").trim().slice(0, 120);
  if (!name) throw new VirtualTagConfigError("Name is required");
  const input = new URLSearchParams(typeof r.params === "string" ? r.params : "");
  const params = new URLSearchParams();
  let filter: string | undefined;
  for (const [k, v] of input) {
    if (k === "start" || k === "end" || k === "demo" || k === "format") continue;
    if (k === "filter") {
      filter = v;
      continue;
    }
    if (!PARAM_KEYS.test(k)) throw new VirtualTagConfigError(`Unsupported report parameter ${k}`);
    params.append(k, v);
  }
  if (r.filter !== undefined && r.filter !== null) {
    if (typeof r.filter !== "string") throw new VirtualTagConfigError("filter must be a filter expression string");
    if (filter !== undefined && filter !== r.filter) throw new VirtualTagConfigError("Send the filter expression either as filter or inside params, not both");
    filter = r.filter;
  }
  if (filter !== undefined && filter.length > MAX_FILTER_CHARS) throw new VirtualTagConfigError(`filter is limited to ${MAX_FILTER_CHARS} characters`);
  if (filter !== undefined && !filter.trim()) filter = undefined;
  const range = parseRange(r.range);
  if (r.forecast !== undefined && typeof r.forecast !== "boolean") throw new VirtualTagConfigError("Forecast must be true or false");
  const forecast = r.forecast === true;
  if (forecast && range.kind === "last-month") throw new VirtualTagConfigError("A forecast needs a range that includes today; last month is already complete");
  const rep: SavedReport = {
    id: existing?.id ?? newId("rep"),
    name,
    description: typeof r.description === "string" ? r.description.trim().slice(0, 500) || undefined : undefined,
    params: params.toString(),
    ...(filter !== undefined ? { filter } : {}),
    range,
    chart: r.chart === "table" ? "table" : "stacked",
    folder: parseFolder(r.folder),
    forecast: forecast || undefined,
    schedule: parseSchedule(r.schedule, channelIds),
    createdBy: existing?.createdBy ?? by,
    updatedAt: now.toISOString(),
  };
  try {
    reportQuery(rep, now);
  } catch (err) {
    if (err instanceof CostQueryError) throw new VirtualTagConfigError(err.message);
    throw err;
  }
  return rep;
}

export function parseDashboard(raw: unknown, by: string, known: { reports: Set<string>; metrics: Set<string>; policies: Set<string> }, existing?: Dashboard, now = new Date()): Dashboard {
  if (!raw || typeof raw !== "object") throw new VirtualTagConfigError("Body must be an object");
  const r = raw as Record<string, unknown>;
  const name = String(r.name ?? "").trim().slice(0, 120);
  if (!name) throw new VirtualTagConfigError("Name is required");
  if (!Array.isArray(r.widgets) || r.widgets.length > 24) throw new VirtualTagConfigError("A dashboard has 0-24 widgets");
  const widgets: Widget[] = r.widgets.map((w, i) => {
    const ww = (w ?? {}) as Record<string, unknown>;
    if (ww.kind === "report" && known.reports.has(String(ww.reportId))) return { kind: "report", reportId: String(ww.reportId) };
    if (ww.kind === "unit-cost" && known.metrics.has(String(ww.metricId))) return { kind: "unit-cost", metricId: String(ww.metricId) };
    if (ww.kind === "showback" && known.policies.has(String(ww.policyId))) return { kind: "showback", policyId: String(ww.policyId) };
    throw new VirtualTagConfigError(`Widget ${i + 1}: unknown kind or missing report / metric / policy`);
  });
  return { id: existing?.id ?? newId("dash"), name, widgets, createdBy: existing?.createdBy ?? by, updatedAt: now.toISOString() };
}

/** Is a scheduled report due on this (UTC) day? Returns the period key used for dedupe. */
export function dueToday(s: ReportSchedule, now: Date): string | null {
  const d = day(now);
  if (s.frequency === "weekly") return (now.getUTCDay() || 7) === s.weekday ? d : null;
  return now.getUTCDate() === s.dayOfMonth ? d.slice(0, 7) : null;
}

/** Reports grouped by folder, folders A-Z with "" (no folder) last, reports A-Z inside each. */
export function groupByFolder(reports: SavedReport[]): [string, SavedReport[]][] {
  const m = new Map<string, SavedReport[]>();
  for (const r of reports) {
    const f = r.folder ?? "";
    m.set(f, [...(m.get(f) ?? []), r]);
  }
  return [...m]
    .sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))
    .map(([f, list]) => [f, [...list].sort((x, y) => x.name.localeCompare(y.name))]);
}
