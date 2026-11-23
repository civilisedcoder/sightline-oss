/**
 * In-memory grouping over line attributes, with the same semantics as the
 * CUR SQL (buildCurCostQuery): exact-match filters, "(none)" for empty
 * groups, virtual tags evaluated by the same rules. Used for demo fixtures
 * and for Cost Explorer results when a virtual tag or two group-bys apply.
 */
import { evaluateVirtualTag, matchValues, type LineAttrs } from "@/lib/allocation/virtual-tags";
import { matchesWhere } from "@/lib/filter-lang";
import { AWS_PROVIDER, CostQueryError, GROUP_SEP, type CostDimension, type CostQuery, type CostRow } from "./types";

export interface AttrLine {
  attrs: LineAttrs;
  cost: number;
}

export function attrValue(a: LineAttrs, dim: CostDimension, q: CostQuery): string {
  if (dim === "vtag") {
    if (!q.vtag) throw new CostQueryError("Virtual tag not found", 404);
    return evaluateVirtualTag(q.vtag, a);
  }
  if (dim === "tag") return a.tags[q.tagKey!] ?? "";
  if (dim === "provider") return a.provider ?? AWS_PROVIDER;
  return a[dim] ?? "";
}

export function groupLabel(a: LineAttrs, q: CostQuery): string {
  const g1 = attrValue(a, q.groupBy, q) || "(none)";
  if (!q.groupBy2) return g1;
  return `${g1}${GROUP_SEP}${attrValue(a, q.groupBy2, q) || "(none)"}`;
}

const activeFilters = (q: CostQuery, filterDims?: readonly CostDimension[]) =>
  (Object.entries(q.filters) as [CostDimension, string[]][])
    .filter(([d, v]) => v?.length && (!filterDims || filterDims.includes(d)))
    .map(([d, v]) => [d, matchValues(d, v)] as const);

/** True when the line is in the query's date range and passes every filter. */
export function lineMatches(q: CostQuery, attrs: LineAttrs): boolean {
  if (attrs.date < q.start || attrs.date >= q.end) return false;
  return activeFilters(q).every(([d, vals]) => vals.includes(attrValue(attrs, d, q))) && matchesWhere(q.where, attrs);
}

/**
 * Filter (only the given dimensions, or all) and group into daily rows. The
 * filter expression (`q.where`) is applied unless `opts.where` is false (Cost
 * Explorer already applied it server-side).
 */
export function aggregateAttrLines(q: CostQuery, lines: Iterable<AttrLine>, filterDims?: readonly CostDimension[], opts: { where?: boolean } = {}): CostRow[] {
  const acc = new Map<string, number>();
  const filters = activeFilters(q, filterDims);
  const where = opts.where === false ? undefined : q.where;
  for (const { attrs, cost } of lines) {
    if (attrs.date < q.start || attrs.date >= q.end) continue;
    if (!filters.every(([d, vals]) => vals.includes(attrValue(attrs, d, q)))) continue;
    if (!matchesWhere(where, attrs)) continue;
    const k = `${attrs.date}\u0000${groupLabel(attrs, q)}`;
    acc.set(k, (acc.get(k) ?? 0) + cost);
  }
  return [...acc.entries()].map(([k, cost]) => {
    const [date, group] = k.split("\u0000") as [string, string];
    return { date, group, cost };
  });
}
