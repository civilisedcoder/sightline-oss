/**
 * Unit costs and business metrics. A metric is either a count (orders, active
 * users, GB served...) or revenue (a currency amount per day). Daily values
 * come from a CSV upload, the API, a CloudWatch metric (read-only
 * cloudwatch:GetMetricData, already in the Sightline role), a Datadog metrics
 * query or Metronome (both read-only, through a business metric connection).
 * Count metrics give cost per unit = scoped cost ÷ value; revenue metrics give
 * gross margin = revenue − scoped cost (margin.ts). Per day, week and month.
 * Deterministic; no AI.
 */
import { newId, VirtualTagConfigError } from "@/lib/allocation/virtual-tags";
import { COST_DIMENSIONS, type CostDimension, type CostRow } from "@/lib/cost-data/types";
import { ConfigError } from "@/lib/platform/config-error";

/** Platform-store document holding the metric definitions (points live in unit-points-<id>). */
export const UNIT_METRICS_KEY = "unit-metrics";

export const METRIC_SOURCES = ["csv", "api", "cloudwatch", "datadog", "metronome"] as const;
export type MetricSource = (typeof METRIC_SOURCES)[number];
/** count: units per day (cost per unit). revenue: money per day in `currency` (gross margin). */
export const METRIC_KINDS = ["count", "revenue"] as const;
export type MetricKind = (typeof METRIC_KINDS)[number];
export const DD_ROLLUPS = ["sum", "avg", "max", "min"] as const;
export const METRONOME_MEASURES = ["revenue", "usage"] as const;
export const METRONOME_LABELS = ["name", "ingest_alias", "id"] as const;
export const CW_STATS = ["Sum", "Average", "Maximum", "Minimum", "SampleCount"] as const;

export interface CloudWatchMetricRef {
  region: string;
  namespace: string;
  metricName: string;
  dimensions: { name: string; value: string }[];
  stat: (typeof CW_STATS)[number];
}

/** A Datadog metrics query, read daily (GET /api/v1/query, scope timeseries_query). */
export interface DatadogMetricRef {
  /** Business metric connection (kind datadog) holding the keys. */
  connectionId: string;
  /** Datadog metrics query, e.g. sum:shop.orders.completed{env:prod}.as_count(). Sightline adds .rollup(<rollup>, 86400). */
  query: string;
  rollup: (typeof DD_ROLLUPS)[number];
}

/** Metronome revenue (invoice breakdowns, per day) or billable-metric usage. */
export interface MetronomeMetricRef {
  connectionId: string;
  measure: (typeof METRONOME_MEASURES)[number];
  /** usage: the billable metric to read. */
  billableMetricId?: string;
  /** Optional: only these customers (default: every customer). */
  customerIds?: string[];
}

export interface CostScope {
  /** Exact-match cost filters, same semantics as the cost explorer. */
  filters: Partial<Record<CostDimension, string[]>>;
  tagKey?: string;
  vtagId?: string;
}

export interface UnitMetric {
  id: string;
  name: string;
  /** Singular unit label, e.g. "order" (revenue metrics: the currency code). */
  unit: string;
  /** Absent on metrics saved before 11 Nov 2026: read as "count". */
  kind?: MetricKind;
  /** Revenue metrics only: ISO 4217 code. Sightline never converts currencies. */
  currency?: string;
  source: MetricSource;
  cloudwatch?: CloudWatchMetricRef;
  datadog?: DatadogMetricRef;
  metronome?: MetronomeMetricRef;
  scope: CostScope;
  updatedAt: string;
  updatedBy: string;
}

export type Points = Record<string, number>;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isRealDate = (s: string) => DATE_RE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const CW_NAME_RE = /^[\w./#:\- ]{1,255}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const CONN_ID_RE = /^mc-[a-z0-9]{10}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const metricKind = (m: Pick<UnitMetric, "kind">): MetricKind => m.kind ?? "count";
export const MAX_POINTS = 5000;

export function parseUnitMetric(raw: unknown, by: string, existing?: UnitMetric, now = new Date()): UnitMetric {
  if (!raw || typeof raw !== "object") throw new VirtualTagConfigError("Body must be an object");
  const r = raw as Record<string, unknown>;
  // Over-long values are rejected, not truncated, so API / Terraform writes round-trip exactly.
  const name = String(r.name ?? "").trim();
  if (!name) throw new VirtualTagConfigError("Name is required");
  if (name.length > 100) throw new VirtualTagConfigError("Name is at most 100 characters");
  const kind = (r.kind ?? "count") as MetricKind;
  if (!METRIC_KINDS.includes(kind)) throw new VirtualTagConfigError('kind must be "count" (units such as orders) or "revenue" (money per day, for gross margin)');
  let currency: string | undefined;
  if (kind === "revenue") {
    currency = String(r.currency ?? "").trim();
    if (!CURRENCY_RE.test(currency)) throw new VirtualTagConfigError("currency is required for a revenue metric: a 3-letter ISO 4217 code in capitals, e.g. USD or GBP (Sightline never converts currencies)");
  } else if (r.currency !== undefined && r.currency !== null && r.currency !== "") {
    throw new VirtualTagConfigError("currency only applies to revenue metrics");
  }
  const unit = String(r.unit ?? (kind === "revenue" ? currency : "") ?? "").trim();
  if (!/^[\p{L}\p{N} _./-]{1,40}$/u.test(unit)) throw new VirtualTagConfigError("Unit label is required: 1-40 letters, digits, spaces or _ . / - (e.g. order)");
  const source = r.source as MetricSource;
  if (!METRIC_SOURCES.includes(source)) throw new VirtualTagConfigError(`source must be one of ${METRIC_SOURCES.join(", ")}`);
  for (const other of ["cloudwatch", "datadog", "metronome"] as const) {
    if (other !== source && r[other] !== undefined && r[other] !== null) throw new VirtualTagConfigError(`${other} settings only apply when source is ${other}`);
  }
  let datadog: DatadogMetricRef | undefined;
  if (source === "datadog") {
    const d = (r.datadog ?? {}) as Record<string, unknown>;
    const connectionId = String(d.connectionId ?? "").trim();
    if (!CONN_ID_RE.test(connectionId)) throw new VirtualTagConfigError("datadog.connectionId must be a business metric connection id (mc-…)");
    const query = String(d.query ?? "").trim();
    if (!query || query.length > 1000 || /[\u0000-\u001f\u007f]/.test(query)) throw new VirtualTagConfigError("datadog.query is required: one Datadog metrics query, at most 1000 characters");
    if (/\.rollup\s*\(/i.test(query)) throw new VirtualTagConfigError("Leave .rollup() out of datadog.query: Sightline adds .rollup(<rollup>, 86400) so values are whole UTC days");
    const rollup = (d.rollup ?? "sum") as DatadogMetricRef["rollup"];
    if (!DD_ROLLUPS.includes(rollup)) throw new VirtualTagConfigError(`datadog.rollup must be one of ${DD_ROLLUPS.join(", ")}`);
    datadog = { connectionId, query, rollup };
  }
  let metronome: MetronomeMetricRef | undefined;
  if (source === "metronome") {
    const m = (r.metronome ?? {}) as Record<string, unknown>;
    const connectionId = String(m.connectionId ?? "").trim();
    if (!CONN_ID_RE.test(connectionId)) throw new VirtualTagConfigError("metronome.connectionId must be a business metric connection id (mc-…)");
    const measure = (m.measure ?? (kind === "revenue" ? "revenue" : "usage")) as MetronomeMetricRef["measure"];
    if (!METRONOME_MEASURES.includes(measure)) throw new VirtualTagConfigError('metronome.measure must be "revenue" (daily invoice revenue) or "usage" (a billable metric)');
    if (measure === "revenue" && kind !== "revenue") throw new VirtualTagConfigError('Metronome invoice revenue needs kind "revenue" (with its currency)');
    if (measure === "usage" && kind !== "count") throw new VirtualTagConfigError('Metronome usage is a count: use kind "count"');
    const billableMetricId = typeof m.billableMetricId === "string" && m.billableMetricId.trim() ? m.billableMetricId.trim().toLowerCase() : undefined;
    if (measure === "usage" && (!billableMetricId || !UUID_RE.test(billableMetricId))) throw new VirtualTagConfigError("metronome.billableMetricId (a Metronome billable metric UUID) is required for usage");
    if (measure === "revenue" && billableMetricId) throw new VirtualTagConfigError("metronome.billableMetricId only applies to usage");
    const rawIds = m.customerIds === undefined || m.customerIds === null ? [] : Array.isArray(m.customerIds) ? m.customerIds : String(m.customerIds).split(",");
    const customerIds = [...new Set(rawIds.map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
    if (customerIds.length > 100 || customerIds.some((x) => !UUID_RE.test(x))) throw new VirtualTagConfigError("metronome.customerIds must be at most 100 Metronome customer UUIDs");
    metronome = { connectionId, measure, ...(billableMetricId ? { billableMetricId } : {}), ...(customerIds.length ? { customerIds } : {}) };
  }
  let cloudwatch: CloudWatchMetricRef | undefined;
  if (source === "cloudwatch") {
    const c = (r.cloudwatch ?? {}) as Record<string, unknown>;
    const region = String(c.region ?? "").trim();
    if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) throw new VirtualTagConfigError("CloudWatch region is invalid");
    const namespace = String(c.namespace ?? "").trim();
    const metricName = String(c.metricName ?? "").trim();
    if (!CW_NAME_RE.test(namespace) || !CW_NAME_RE.test(metricName)) throw new VirtualTagConfigError("CloudWatch namespace and metric name are required");
    const dims = Array.isArray(c.dimensions) ? c.dimensions : [];
    if (dims.length > 30) throw new VirtualTagConfigError("At most 30 CloudWatch dimensions");
    const dimensions = dims.map((d) => {
      const dd = (d ?? {}) as Record<string, unknown>;
      const n = String(dd.name ?? "").trim();
      const v = String(dd.value ?? "").trim();
      if (!CW_NAME_RE.test(n) || !v || v.length > 1024) throw new VirtualTagConfigError("CloudWatch dimensions need a name and value");
      return { name: n, value: v };
    });
    const stat = (c.stat ?? "Sum") as CloudWatchMetricRef["stat"];
    if (!CW_STATS.includes(stat)) throw new VirtualTagConfigError(`stat must be one of ${CW_STATS.join(", ")}`);
    cloudwatch = { region, namespace, metricName, dimensions, stat };
  }
  const s = (r.scope ?? {}) as Record<string, unknown>;
  const filters: CostScope["filters"] = {};
  for (const [k, v] of Object.entries((s.filters ?? {}) as Record<string, unknown>)) {
    if (!(COST_DIMENSIONS as readonly string[]).includes(k)) throw new VirtualTagConfigError(`Unknown cost filter ${k}`);
    const vals = (Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => String(x).trim()).filter(Boolean);
    if (vals.length > 50 || vals.some((x) => x.length > 512)) throw new VirtualTagConfigError(`Too many or too long values for ${k}`);
    if (vals.length) filters[k as CostDimension] = [...new Set(vals)];
  }
  const tagKey = typeof s.tagKey === "string" && s.tagKey.trim() ? s.tagKey.trim() : undefined;
  if (tagKey && tagKey.length > 128) throw new VirtualTagConfigError("tagKey is at most 128 characters");
  const vtagId = typeof s.vtagId === "string" && s.vtagId.trim() ? s.vtagId.trim() : undefined;
  if (filters.tag && !tagKey) throw new VirtualTagConfigError("tagKey is required for a tag filter");
  if (filters.vtag && !vtagId) throw new VirtualTagConfigError("Pick a virtual tag for the virtual tag filter");
  return { id: existing?.id ?? newId("um"), name, unit, kind, ...(currency ? { currency } : {}), source, ...(cloudwatch ? { cloudwatch } : {}), ...(datadog ? { datadog } : {}), ...(metronome ? { metronome } : {}), scope: { filters, ...(tagKey ? { tagKey } : {}), ...(vtagId ? { vtagId } : {}) }, updatedAt: now.toISOString(), updatedBy: by };
}

export class PointsConfigError extends ConfigError {}

export interface PointsOptions {
  /** Revenue metrics may have negative days (refunds, credits). Counts may not. */
  allowNegative?: boolean;
}

function checkPoint(date: string, value: number, where: string, opts: PointsOptions = {}) {
  if (!isRealDate(date)) throw new PointsConfigError(`${where}: date must be YYYY-MM-DD`);
  if (!Number.isFinite(value) || Math.abs(value) > 1e15) throw new PointsConfigError(`${where}: value must be a number`);
  if (value < 0 && !opts.allowNegative) throw new PointsConfigError(`${where}: value must be a non-negative number`);
}

/**
 * CSV: `date,value` per line (header optional, comma/semicolon/tab, quoted
 * cells ok). Duplicate dates are summed. Values may use thousands separators.
 */
export function parsePointsCsv(text: string, opts: PointsOptions = {}): Points {
  if (text.length > 1_000_000) throw new PointsConfigError("CSV is too large (1 MB max)");
  const out: Points = {};
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > MAX_POINTS + 1) throw new PointsConfigError(`At most ${MAX_POINTS} rows`);
  lines.forEach((line, i) => {
    const cells = line.split(/[,;\t](?=(?:[^"]*"[^"]*")*[^"]*$)/).map((c) => c.trim().replace(/^"|"$/g, ""));
    if (i === 0 && !DATE_RE.test(cells[0] ?? "")) return; // header
    if (cells.length < 2) throw new PointsConfigError(`Line ${i + 1}: expected date,value`);
    const date = cells[0]!;
    const value = Number(cells[1]!.replace(/[_\s]/g, "").replace(/,(?=\d{3}\b)/g, ""));
    checkPoint(date, value, `Line ${i + 1}`, opts);
    out[date] = (out[date] ?? 0) + value;
  });
  if (!Object.keys(out).length) throw new PointsConfigError("No data rows found (expected date,value)");
  return out;
}

export function parsePointsJson(raw: unknown, opts: PointsOptions = {}): Points {
  const arr = (raw as { points?: unknown })?.points;
  if (!Array.isArray(arr) || !arr.length) throw new PointsConfigError("Body must be { points: [{ date, value }] }");
  if (arr.length > MAX_POINTS) throw new PointsConfigError(`At most ${MAX_POINTS} points per request`);
  const out: Points = {};
  arr.forEach((p, i) => {
    const pp = (p ?? {}) as Record<string, unknown>;
    const date = String(pp.date ?? "");
    const value = Number(pp.value);
    checkPoint(date, value, `Point ${i + 1}`, opts);
    out[date] = (out[date] ?? 0) + value;
  });
  return out;
}

/** merge: new dates overwrite; replace: only the new points remain. Keeps the newest MAX_POINTS days. */
export function mergePoints(existing: Points, incoming: Points, mode: "merge" | "replace"): Points {
  const all = mode === "replace" ? { ...incoming } : { ...existing, ...incoming };
  const keys = Object.keys(all).sort();
  return Object.fromEntries(keys.slice(-MAX_POINTS).map((k) => [k, all[k]!]));
}

export interface UnitCostPoint {
  period: string;
  cost: number;
  value: number;
  /** null when the metric is zero or missing for the period. */
  unitCost: number | null;
}

export interface UnitCostResult {
  metricId: string;
  unit: string;
  currency: string;
  daily: UnitCostPoint[];
  weekly: UnitCostPoint[];
  monthly: UnitCostPoint[];
  total: UnitCostPoint;
  /** Days with cost but no metric value (excluded from unit cost). */
  missingDays: string[];
}

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function isoWeek(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const y = d.getUTCFullYear();
  const w = Math.ceil(((d.getTime() - Date.UTC(y, 0, 1)) / 86_400_000 + 1) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}

/**
 * Join daily cost with daily metric values. Periods only count days that
 * have a metric value, so a missing upload doesn't make units look cheap.
 */
export function computeUnitCosts(metric: Pick<UnitMetric, "id" | "unit">, dates: string[], costRows: CostRow[], points: Points, currency: string): UnitCostResult {
  const costByDay = new Map<string, number>();
  for (const r of costRows) costByDay.set(r.date, (costByDay.get(r.date) ?? 0) + r.cost);
  const daily: UnitCostPoint[] = dates.map((d) => {
    const cost = r6(costByDay.get(d) ?? 0);
    const value = points[d] ?? 0;
    return { period: d, cost, value, unitCost: points[d] !== undefined && value > 0 ? r6(cost / value) : null };
  });
  const roll = (key: (d: string) => string) => {
    const m = new Map<string, { cost: number; value: number }>();
    for (const p of daily) {
      if (p.unitCost === null) continue;
      const k = key(p.period);
      const cur = m.get(k) ?? { cost: 0, value: 0 };
      m.set(k, { cost: cur.cost + p.cost, value: cur.value + p.value });
    }
    return [...m.entries()].map(([period, x]) => ({ period, cost: r6(x.cost), value: r6(x.value), unitCost: x.value > 0 ? r6(x.cost / x.value) : null }));
  };
  const counted = daily.filter((p) => p.unitCost !== null);
  const tc = counted.reduce((s, p) => s + p.cost, 0);
  const tv = counted.reduce((s, p) => s + p.value, 0);
  return {
    metricId: metric.id,
    unit: metric.unit,
    currency,
    daily,
    weekly: roll(isoWeek),
    monthly: roll((d) => d.slice(0, 7)),
    total: { period: "total", cost: r6(tc), value: r6(tv), unitCost: tv > 0 ? r6(tc / tv) : null },
    missingDays: daily.filter((p) => p.unitCost === null && p.cost !== 0).map((p) => p.period),
  };
}
