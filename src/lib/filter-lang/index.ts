/**
 * Sightline filter language (VQL-compatible): parse, compile to the existing
 * filter model, evaluate, and format back. See docs/filter-language.md.
 */
import { conditionMatches, type LineAttrs } from "@/lib/allocation/virtual-tags";
import type { CostDimension } from "@/lib/cost-data/types";
import { COST_DIMENSIONS } from "@/lib/cost-data/types";
import { compileFilter, formatCompiled, type CompiledFilter, type FilterWhere } from "./syntax";

export * from "./syntax";

/** Deterministic evaluation of an OR-of-ANDs on one cost line (same evaluator as virtual tag rules). */
export function matchesWhere(where: FilterWhere | undefined, attrs: LineAttrs): boolean {
  if (!where?.length) return true;
  return where.some((group) => group.every((c) => conditionMatches(c, attrs)));
}

export interface QueryFilterParts {
  /** Classic exact-match filters (OR within a dimension, AND across). */
  filters: Partial<Record<CostDimension, string[]>>;
  tagKey?: string;
  vtagId?: string;
  /** Present only when the expression needs more than the classic filters. */
  where?: FilterWhere;
}

/**
 * Map a compiled filter onto the cost query model: a plain AND of `=` / `IN`
 * (one condition per dimension, at most one tag key, no empty values) uses the
 * classic exact-match filters, exactly as `filter.<dim>=` params do;
 * anything richer is carried as `where`.
 */
export function toQueryParts(c: CompiledFilter): QueryFilterParts {
  const out: QueryFilterParts = { filters: {} };
  if (c.vtag) {
    out.vtagId = c.vtag.id;
    out.filters.vtag = c.vtag.values;
  }
  if (!c.where.length) return out;
  const g = c.where[0]!;
  const dims = g.map((x) => x.dim);
  const classic =
    c.where.length === 1 &&
    g.every((x) => x.op === "in" && !x.values.includes("")) &&
    new Set(dims).size === dims.length;
  if (!classic) return { ...out, where: c.where };
  for (const x of g) {
    out.filters[x.dim as CostDimension] = x.values;
    if (x.dim === "tag") out.tagKey = x.tagKey;
  }
  return out;
}

/** Display existing classic filters (saved reports, budgets, explorer URLs) as an expression. */
export function filtersToExpression(filters: Partial<Record<CostDimension, string[]>>, opts: { tagKey?: string; vtagId?: string } = {}): string {
  const group = COST_DIMENSIONS.filter((d) => d !== "vtag" && filters[d]?.length && (d !== "tag" || opts.tagKey)).map((d) => ({
    dim: d as Exclude<CostDimension, "vtag">,
    ...(d === "tag" ? { tagKey: opts.tagKey } : {}),
    op: "in" as const,
    values: filters[d]!,
  }));
  const vtag = filters.vtag?.length && opts.vtagId ? { id: opts.vtagId, values: filters.vtag } : undefined;
  return formatCompiled({ where: group.length ? [group] : [], ...(vtag ? { vtag } : {}) });
}

/** Validate an expression and describe it (used by POST /api/v1/filters/validate and the UI). */
export function describeFilter(src: string) {
  const compiled = compileFilter(src);
  const parts = toQueryParts(compiled);
  return {
    valid: true as const,
    canonical: formatCompiled(compiled),
    branches: compiled.where.length,
    usesClassicFilters: !parts.where,
    ...(compiled.vtag ? { virtualTagId: compiled.vtag.id } : {}),
    compiled,
  };
}
