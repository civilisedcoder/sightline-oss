/**
 * Savings vs hygiene: an open opportunity whose estimated monthly saving
 * rounds to $0.00 (two decimals, the way money is displayed) is low-priority
 * hygiene. It stays in Findings/Opportunities behind a filter, but is left out
 * of savings rankings and "open" counts on the overviews. Deterministic.
 */
import type { CostOpportunity } from "./cost-opportunity";

type MoneyLike = Pick<CostOpportunity, "status"> & { economics: Pick<CostOpportunity["economics"], "estimatedMonthlySaving" | "savingUnknown"> };

/** True when the saving displays as 0.00 (unknown savings are not treated as zero). */
export function isZeroSaving(o: MoneyLike): boolean {
  if (o.economics.savingUnknown) return false;
  return Math.round(o.economics.estimatedMonthlySaving * 100) <= 0;
}

/** Open and worth money: counted in savings rankings and open counts. */
export function isSavingsOpportunity(o: MoneyLike): boolean {
  return o.status === "open" && !isZeroSaving(o);
}

export function savingsOpportunities<T extends MoneyLike>(items: readonly T[]): T[] {
  return items.filter(isSavingsOpportunity);
}

export function hygieneOpportunities<T extends MoneyLike>(items: readonly T[]): T[] {
  return items.filter((o) => o.status === "open" && isZeroSaving(o));
}

type CountedOpportunity = MoneyLike & { resource: Pick<CostOpportunity["resource"], "region" | "accountId"> };

/**
 * Opportunity counts for the "Scan run" panel, using the same $0 rule as the
 * savings views: open opportunities whose saving displays as 0.00 are hygiene
 * and are not counted. Recomputed from the scan's opportunities, so runs stored
 * before the $0 rule (or by older versions) show the same numbers as the lists.
 */
export function savingsRunCounts(opportunities: readonly CountedOpportunity[]): {
  total: number;
  byRegion: (region: string, accountId?: string) => number;
  byAccount: (accountId: string) => number;
} {
  const counted = opportunities.filter((o) => o.status === "open" && !isZeroSaving(o));
  return {
    total: counted.length,
    byRegion: (region, accountId) =>
      counted.filter((o) => o.resource.region === region && (accountId === undefined || o.resource.accountId === accountId)).length,
    byAccount: (accountId) => counted.filter((o) => o.resource.accountId === accountId).length,
  };
}
