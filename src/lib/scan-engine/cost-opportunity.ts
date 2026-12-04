/**
 * Sightline CostOpportunity model — first-class FinOps savings candidates.
 * Security posture continues to use Finding; cost checks emit both.
 */

import type { Evidence, FindingStatus } from "./types";
import { isZeroSaving } from "./savings-filter";

export type CostCategory =
  | "idle"
  | "rightsize"
  | "architecture"
  | "commitment"
  | "storage"
  | "ai-spend";

export type CostRisk = "very-low" | "low" | "medium" | "high";
export type CostEffort = "minutes" | "hours" | "days" | "project";

export interface CostResource {
  arn?: string;
  id: string;
  type: string;
  accountId: string;
  /** Account name from AWS Organizations when known. */
  accountName?: string;
  region: string;
  tags: Record<string, string>;
  owner?: string;
}

export interface CostEconomics {
  currentMonthlyCost: number;
  estimatedMonthlySaving: number;
  estimatedAnnualSaving: number;
  savingPercent: number;
  currency: string;
  /** True when no verified price exists: the saving figures are 0 placeholders, not estimates. */
  savingUnknown?: boolean;
  /** How the figure was derived (or why it is unknown). */
  basis?: string;
}

export interface CostAnalysis {
  category: CostCategory;
  confidence: number;
  risk: CostRisk;
  effort: CostEffort;
  lookbackDays: number;
}

export interface CostRecommendation {
  summary: string;
  reasoning: string;
  implementation?: string;
}

export interface CostVerification {
  implementedAt?: string;
  predictedMonthlySaving?: number;
  realisedMonthlySaving?: number;
}

/** Commitment (Savings Plan / Reserved Instance) purchase terms. Recommend only, never purchased. */
export interface CommitmentDetail {
  kind: "savings-plan" | "reserved-instance";
  /** e.g. COMPUTE_SP, EC2_INSTANCE_SP, or the RI service. */
  offering: string;
  term: "ONE_YEAR" | "THREE_YEARS";
  payment: "NO_UPFRONT" | "PARTIAL_UPFRONT" | "ALL_UPFRONT";
  upfrontCost: number;
  recurringMonthlyCost: number;
  /** SP: $/hour commitment; RI: number of instances (normalised units when given). */
  hourlyCommitment?: number;
  quantity?: number;
  instanceType?: string;
  estimatedMonthlyOnDemandCost: number;
  estimatedUtilizationPercent?: number;
  /** Months until cumulative commitment cost ≤ cumulative on-demand cost (0 = immediately). */
  breakEvenMonths: number;
  /** AWS's own break-even figure when provided (RIs), for cross-checking. */
  awsBreakEvenMonths?: number;
  lookbackDays: number;
  source: "cost-explorer" | "fixture";
}

export interface CostOpportunity {
  id: string;
  resource: CostResource;
  economics: CostEconomics;
  analysis: CostAnalysis;
  evidence: Evidence[];
  recommendation: CostRecommendation;
  verification?: CostVerification;
  checkId: string;
  status: FindingStatus;
  commitment?: CommitmentDetail;
}

export interface RegionCostSummary {
  region: string;
  opportunityCount: number;
  potentialMonthlySaving: number;
  highConfidenceMonthlySaving: number;
}

export interface AccountCostSummary {
  accountId: string;
  accountName?: string;
  opportunityCount: number;
  potentialMonthlySaving: number;
  highConfidenceMonthlySaving: number;
  /** Month-to-date spend for this account (Cost Explorer), when known. */
  monthlySpend?: number;
}

export interface CostSummary {
  currency: string;
  /** Account-level spend for the month (Cost Explorer covers all regions). */
  monthlySpend?: number;
  /** Sum across every scanned region. */
  potentialMonthlySaving: number;
  highConfidenceMonthlySaving: number;
  /** Per-region breakdown of open opportunities, sorted by saving desc. */
  byRegion: RegionCostSummary[];
  /**
   * Per-account breakdown of open opportunities, sorted by saving desc.
   * One entry for single-account scans; every scanned account for org scans
   * (accounts with no opportunities are listed with zero savings).
   */
  byAccount: AccountCostSummary[];
  /** Opportunities whose saving was verified after an IaC PR merged (overlay; not stored). */
  realised?: RealisedSummary;
}

export interface RealisedSummary {
  count: number;
  predictedMonthlySaving: number;
  realisedMonthlySaving: number;
}

/** Confidence >= this counts toward highConfidenceMonthlySaving. */
export const HIGH_CONFIDENCE_THRESHOLD = 0.75;

export interface SummariseAccountsInput {
  /** Accounts to list even when they have no opportunities (e.g. scanned / failed accounts). */
  accounts?: { accountId: string; accountName?: string }[];
  /** Month-to-date spend per account id (Cost Explorer LINKED_ACCOUNT or per-account). */
  spendByAccount?: Map<string, number>;
}

export function summariseOpportunities(
  opportunities: CostOpportunity[],
  currency: string,
  monthlySpend?: number,
  accountsInput: SummariseAccountsInput = {}
): CostSummary {
  // $0 hygiene items are left out of savings counts (see savings-filter.ts).
  const open = opportunities.filter((o) => o.status === "open" && !isZeroSaving(o));
  const potentialMonthlySaving = round2(
    open.reduce((s, o) => s + o.economics.estimatedMonthlySaving, 0)
  );
  const highConfidenceMonthlySaving = round2(
    open
      .filter((o) => o.analysis.confidence >= HIGH_CONFIDENCE_THRESHOLD)
      .reduce((s, o) => s + o.economics.estimatedMonthlySaving, 0)
  );
  return {
    currency,
    ...(monthlySpend !== undefined ? { monthlySpend: round2(monthlySpend) } : {}),
    potentialMonthlySaving,
    highConfidenceMonthlySaving,
    byRegion: summariseByRegion(open),
    byAccount: summariseByAccount(open, accountsInput),
  };
}

/**
 * Aggregate open opportunities per account (deterministic order: saving desc,
 * then account id). Known accounts without opportunities are included at 0.
 */
export function summariseByAccount(
  opportunities: CostOpportunity[],
  input: SummariseAccountsInput = {}
): AccountCostSummary[] {
  const acc = new Map<
    string,
    { name?: string; count: number; potential: number; high: number }
  >();
  for (const a of input.accounts ?? []) {
    if (!acc.has(a.accountId)) {
      acc.set(a.accountId, { name: a.accountName, count: 0, potential: 0, high: 0 });
    }
  }
  for (const o of opportunities) {
    if (o.status !== "open") continue;
    const id = o.resource.accountId;
    const cur = acc.get(id) ?? { name: o.resource.accountName, count: 0, potential: 0, high: 0 };
    cur.name = cur.name ?? o.resource.accountName;
    cur.count += 1;
    cur.potential += o.economics.estimatedMonthlySaving;
    if (o.analysis.confidence >= HIGH_CONFIDENCE_THRESHOLD) {
      cur.high += o.economics.estimatedMonthlySaving;
    }
    acc.set(id, cur);
  }
  return [...acc.entries()]
    .map(([accountId, v]) => {
      const spend = input.spendByAccount?.get(accountId);
      return {
        accountId,
        ...(v.name ? { accountName: v.name } : {}),
        opportunityCount: v.count,
        potentialMonthlySaving: round2(v.potential),
        highConfidenceMonthlySaving: round2(v.high),
        ...(spend !== undefined ? { monthlySpend: round2(spend) } : {}),
      };
    })
    .sort(
      (a, b) =>
        b.potentialMonthlySaving - a.potentialMonthlySaving ||
        a.accountId.localeCompare(b.accountId)
    );
}

/** Aggregate open opportunities per region (deterministic order). */
export function summariseByRegion(
  opportunities: CostOpportunity[]
): RegionCostSummary[] {
  const acc = new Map<string, { count: number; potential: number; high: number }>();
  for (const o of opportunities) {
    if (o.status !== "open") continue;
    const region = o.resource.region;
    const cur = acc.get(region) ?? { count: 0, potential: 0, high: 0 };
    cur.count += 1;
    cur.potential += o.economics.estimatedMonthlySaving;
    if (o.analysis.confidence >= HIGH_CONFIDENCE_THRESHOLD) {
      cur.high += o.economics.estimatedMonthlySaving;
    }
    acc.set(region, cur);
  }
  return [...acc.entries()]
    .map(([region, v]) => ({
      region,
      opportunityCount: v.count,
      potentialMonthlySaving: round2(v.potential),
      highConfidenceMonthlySaving: round2(v.high),
    }))
    .sort(
      (a, b) =>
        b.potentialMonthlySaving - a.potentialMonthlySaving ||
        a.region.localeCompare(b.region)
    );
}

export function rankByMonthlySaving(
  opportunities: CostOpportunity[]
): CostOpportunity[] {
  return [...opportunities].sort(
    (a, b) =>
      b.economics.estimatedMonthlySaving - a.economics.estimatedMonthlySaving
  );
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function getSightlineCurrency(): string {
  // USD by default (AWS list prices and most Cost Explorer accounts are USD);
  // set SIGHTLINE_CURRENCY=GBP for a GBP-billed account.
  const raw = (process.env.SIGHTLINE_CURRENCY ?? "USD").trim().toUpperCase();
  return raw === "GBP" ? "GBP" : "USD";
}

export { currencySymbol, formatMoney } from "@/lib/currency";
