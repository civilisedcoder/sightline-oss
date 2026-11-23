/**
 * Server-side memory of the opportunities from recent scans, so the explain
 * endpoint can use server-computed figures instead of client-supplied ones.
 * In-memory only (lost on restart / per serverless instance); the explain API
 * falls back to a validated opportunity in the request body.
 */

import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";

export const MAX_REMEMBERED_OPPORTUNITIES = 5000;

const globalKey = "__sightlineRecentOpportunities" as const;
const g = globalThis as typeof globalThis & { [globalKey]?: Map<string, CostOpportunity> };
const recent: Map<string, CostOpportunity> = (g[globalKey] ??= new Map());

export function rememberOpportunities(list: CostOpportunity[] | undefined): void {
  for (const o of list ?? []) {
    if (!o?.id) continue;
    recent.delete(o.id);
    recent.set(o.id, o);
  }
  while (recent.size > MAX_REMEMBERED_OPPORTUNITIES) {
    const oldest = recent.keys().next().value;
    if (oldest === undefined) break;
    recent.delete(oldest);
  }
}

export function getRememberedOpportunity(id: string): CostOpportunity | undefined {
  return recent.get(id);
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string";

/** Shape check for an opportunity supplied in a request body. */
export function isCostOpportunityLike(v: unknown): v is CostOpportunity {
  const o = v as CostOpportunity;
  return Boolean(
    o &&
      isStr(o.id) &&
      o.id.length <= 300 &&
      o.resource &&
      isStr(o.resource.id) &&
      isStr(o.resource.type) &&
      isStr(o.resource.region) &&
      o.economics &&
      isNum(o.economics.currentMonthlyCost) &&
      isNum(o.economics.estimatedMonthlySaving) &&
      isNum(o.economics.estimatedAnnualSaving) &&
      isNum(o.economics.savingPercent) &&
      isStr(o.economics.currency) &&
      o.analysis &&
      isNum(o.analysis.confidence) &&
      isStr(o.analysis.category) &&
      isStr(o.analysis.risk) &&
      isStr(o.analysis.effort) &&
      isNum(o.analysis.lookbackDays) &&
      Array.isArray(o.evidence) &&
      o.evidence.length <= 50 &&
      o.recommendation &&
      isStr(o.recommendation.summary) &&
      isStr(o.recommendation.reasoning) &&
      isStr(o.checkId)
  );
}
