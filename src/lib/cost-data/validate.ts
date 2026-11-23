import { compileFilter } from "@/lib/filter-lang/syntax";
import { toQueryParts } from "@/lib/filter-lang";
import {
  COST_DIMENSIONS,
  COST_METRICS,
  CostQueryError,
  isCostDimension,
  type CostDimension,
  type CostMetric,
  type CostQuery,
} from "./types";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** AWS tag keys: letters, digits, spaces and + - = . _ : / @ (max 128). */
export const TAG_KEY_RE = /^[\p{L}\p{N} +\-=._:/@]{1,128}$/u;
/** Filter values are matched exactly and passed as bound parameters; still bounded. */
const MAX_FILTER_VALUES = 50;
const MAX_VALUE_LEN = 512;
export const MAX_RANGE_DAYS = 400;
export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 50;

function isRealDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function daysBetween(start: string, end: string): number {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
}

export function defaultRange(now = new Date()): { start: string; end: string } {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const start = new Date(end.getTime() - 30 * 86_400_000);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

/**
 * Parse and validate a cost query from URL params. Everything outside the
 * allow-list is rejected (never coerced), so nothing user-supplied reaches SQL
 * except as a bound parameter.
 */
export function parseCostQuery(params: URLSearchParams, now = new Date()): CostQuery {
  const def = defaultRange(now);
  const start = params.get("start") ?? def.start;
  const end = params.get("end") ?? def.end;
  if (!isRealDate(start) || !isRealDate(end)) throw new CostQueryError("start and end must be dates (YYYY-MM-DD)");
  const span = daysBetween(start, end);
  if (span <= 0) throw new CostQueryError("end must be after start");
  if (span > MAX_RANGE_DAYS) throw new CostQueryError(`Date range is limited to ${MAX_RANGE_DAYS} days`);

  const groupBy = params.get("groupBy") ?? "service";
  if (!isCostDimension(groupBy)) throw new CostQueryError(`groupBy must be one of: ${COST_DIMENSIONS.join(", ")}`);

  const g2raw = params.get("groupBy2");
  const groupBy2 = g2raw ? g2raw : undefined;
  if (groupBy2 !== undefined && !isCostDimension(groupBy2)) throw new CostQueryError(`groupBy2 must be one of: ${COST_DIMENSIONS.join(", ")}`);
  if (groupBy2 === groupBy) throw new CostQueryError("groupBy2 must differ from groupBy");

  const metric = (params.get("metric") ?? "unblended") as CostMetric;
  if (!COST_METRICS.includes(metric)) throw new CostQueryError(`metric must be one of: ${COST_METRICS.join(", ")}`);

  const tagKeyRaw = params.get("tagKey")?.trim();
  if (tagKeyRaw !== undefined && tagKeyRaw !== "" && !TAG_KEY_RE.test(tagKeyRaw)) throw new CostQueryError("tagKey is not a valid AWS tag key");
  let tagKey = tagKeyRaw || undefined;

  const filters: Partial<Record<CostDimension, string[]>> = {};
  for (const dim of COST_DIMENSIONS) {
    const raw = params.getAll(`filter.${dim}`).flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);
    if (!raw.length) continue;
    if (raw.length > MAX_FILTER_VALUES) throw new CostQueryError(`Too many values for filter.${dim}`);
    if (raw.some((v) => v.length > MAX_VALUE_LEN || /[\u0000-\u001f]/.test(v))) throw new CostQueryError(`filter.${dim} has an invalid value`);
    filters[dim] = [...new Set(raw)];
  }
  for (const key of params.keys()) {
    if (key.startsWith("filter.") && !isCostDimension(key.slice(7))) throw new CostQueryError(`Unknown filter ${key}`);
  }
  if ((groupBy === "tag" || groupBy2 === "tag" || filters.tag) && !tagKey) throw new CostQueryError("tagKey is required to group or filter by tag");
  let vtagRaw = params.get("vtag")?.trim() || undefined;

  // filter=<expression> (src/lib/filter-lang): ANDed with filter.<dim> params.
  const expr = params.get("filter") ?? "";
  let where: CostQuery["where"];
  if (expr.trim()) {
    const parts = toQueryParts(compileFilter(expr));
    if (parts.vtagId) {
      if (vtagRaw && vtagRaw !== parts.vtagId) throw new CostQueryError(`filter references virtual tag "${parts.vtagId}" but vtag is a different virtual tag ("${vtagRaw}")`);
      if (filters.vtag) throw new CostQueryError("Use either filter.vtag or a vtags[...] condition in filter, not both");
      vtagRaw = parts.vtagId;
      filters.vtag = parts.filters.vtag;
    }
    const classic = Object.entries(parts.filters).filter(([d]) => d !== "vtag") as [CostDimension, string[]][];
    const clash = classic.some(([d]) => filters[d]) || (parts.tagKey !== undefined && tagKey !== undefined && parts.tagKey !== tagKey);
    if (!parts.where && !clash) {
      for (const [d, v] of classic) filters[d] = v;
      if (parts.tagKey) tagKey = parts.tagKey;
    } else {
      // Keep the expression as its own OR-of-AND model (still ANDed with the params).
      const c = compileFilter(expr);
      where = c.where.length ? c.where : undefined;
    }
  }
  if (vtagRaw !== undefined && !/^[a-z0-9][a-z0-9-]{0,40}$/.test(vtagRaw)) throw new CostQueryError("vtag must be a virtual tag id");
  if ((groupBy === "vtag" || groupBy2 === "vtag" || filters.vtag) && !vtagRaw) throw new CostQueryError("vtag (virtual tag id) is required to group or filter by virtual tag");

  const limitRaw = params.get("limit");
  const limit = limitRaw === null ? DEFAULT_LIMIT : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new CostQueryError(`limit must be 1-${MAX_LIMIT}`);

  return {
    start,
    end,
    groupBy,
    ...(groupBy2 ? { groupBy2 } : {}),
    ...(vtagRaw ? { vtagId: vtagRaw } : {}),
    tagKey,
    filters,
    ...(where ? { where } : {}),
    ...(expr.trim() ? { filterExpression: expr } : {}),
    metric,
    limit,
  };
}
