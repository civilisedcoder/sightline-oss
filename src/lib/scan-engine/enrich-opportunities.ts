/**
 * Map cost-pillar Findings → CostOpportunity with economics from Cost Explorer
 * or fixture unit estimates. Security findings are left untouched.
 */

import type { BillingAttribution } from "@/lib/billing";
import {
  estimateFromUnits,
  lookupResourceCost,
  normaliseResourceId,
} from "@/lib/billing";
import type { CostOpportunity } from "./cost-opportunity";
import { round2 } from "./cost-opportunity";
import type { Evidence, Finding } from "./types";

const COST_CHECK_IDS = new Set([
  "ec2.unattached-ebs-volumes",
  "ec2.old-ebs-snapshots",
  "ec2.unassociated-elastic-ips",
  "ec2.idle-nat-gateways",
  "elbv2.idle-application-load-balancers",
]);

function asEvidenceArray(evidence: Evidence): Evidence[] {
  return [evidence];
}

function resourceIdFromFinding(f: Finding): string {
  // Log group names contain slashes: the id is everything after ":log-group:".
  const lg = /:log-group:(.+?)(?::\*)?$/.exec(f.resourceArn ?? "");
  if (lg) return lg[1]!;
  if (f.resourceArn) {
    const slash = f.resourceArn.lastIndexOf("/");
    if (slash >= 0) return f.resourceArn.slice(slash + 1);
  }
  // Titles like "Unattached EBS volume: vol-0fixture111 (100 GiB)"
  const vol = /vol-[a-f0-9]+/i.exec(f.id) ?? /vol-[a-f0-9]+/i.exec(f.title);
  if (vol) return vol[0];
  const snap = /snap-[a-f0-9]+/i.exec(f.id) ?? /snap-[a-f0-9]+/i.exec(f.title);
  if (snap) return snap[0];
  const eip = /eipalloc-[a-f0-9]+/i.exec(f.id) ?? /eipalloc-[a-f0-9]+/i.exec(f.resourceArn ?? "");
  if (eip) return eip[0];
  const nat = /nat-[a-f0-9]+/i.exec(f.id) ?? /nat-[a-f0-9]+/i.exec(f.title);
  if (nat) return nat[0];
  const alb = /app\/[^/\s]+\/[a-f0-9]+/i.exec(f.resourceArn ?? "");
  if (alb) return alb[0];
  return f.id;
}

function sizeGiBFromEvidence(evidence: Evidence): number | undefined {
  if (typeof evidence === "string") {
    const m = /sizeGiB=(\d+)/i.exec(evidence) ?? /(\d+)\s*GiB/i.exec(evidence);
    return m ? Number(m[1]) : undefined;
  }
  const raw = evidence.raw as { Size?: number; VolumeSize?: number } | undefined;
  if (raw?.Size) return raw.Size;
  if (raw?.VolumeSize) return raw.VolumeSize;
  const m = /sizeGiB=(\d+)/i.exec(evidence.summary);
  return m ? Number(m[1]) : undefined;
}

interface EstimateProfile {
  category: CostOpportunity["analysis"]["category"];
  confidence: number;
  risk: CostOpportunity["analysis"]["risk"];
  effort: CostOpportunity["analysis"]["effort"];
  lookbackDays: number;
  fixtureFallback: number;
  savingPercent: number;
}

function profileFor(f: Finding): EstimateProfile {
  switch (f.checkId) {
    case "ec2.unattached-ebs-volumes": {
      const gib = sizeGiBFromEvidence(f.evidence) ?? 100;
      return {
        category: "idle",
        confidence: 0.9,
        risk: "very-low",
        effort: "minutes",
        lookbackDays: 0,
        fixtureFallback: estimateFromUnits("ebs-gp3-gib", gib),
        savingPercent: 100,
      };
    }
    case "ec2.old-ebs-snapshots": {
      const gib = sizeGiBFromEvidence(f.evidence) ?? 50;
      return {
        category: "storage",
        confidence: 0.55,
        risk: "medium",
        effort: "hours",
        lookbackDays: 90,
        fixtureFallback: estimateFromUnits("ebs-snapshot-gib", gib),
        savingPercent: 100,
      };
    }
    case "ec2.unassociated-elastic-ips":
      return {
        category: "idle",
        confidence: 0.95,
        risk: "very-low",
        effort: "minutes",
        lookbackDays: 0,
        fixtureFallback: estimateFromUnits("elastic-ip"),
        savingPercent: 100,
      };
    case "ec2.idle-nat-gateways":
      return {
        category: "idle",
        confidence: 0.85,
        risk: "low",
        effort: "hours",
        lookbackDays: 14,
        fixtureFallback: estimateFromUnits("nat-gateway"),
        savingPercent: 100,
      };
    case "elbv2.idle-application-load-balancers":
      return {
        category: "idle",
        confidence: 0.8,
        risk: "low",
        effort: "hours",
        lookbackDays: 14,
        fixtureFallback: estimateFromUnits("application-load-balancer"),
        savingPercent: 100,
      };
    default:
      return {
        category: "idle",
        confidence: 0.5,
        risk: "medium",
        effort: "hours",
        lookbackDays: 0,
        fixtureFallback: 0,
        savingPercent: 100,
      };
  }
}

export function isCostOpportunitySource(f: Finding): boolean {
  return f.pillar === "cost" && (COST_CHECK_IDS.has(f.checkId) || Boolean(f.costHint)) && f.severity !== "info";
}

/**
 * AWS list prices (service-prices.ts, FIXTURE_UNIT_COSTS) are published in USD.
 * Sightline does not convert currencies, so list-price estimates are always
 * labelled USD, even when SIGHTLINE_CURRENCY or Cost Explorer use another unit.
 */
export const LIST_PRICE_CURRENCY = "USD";

/** Opportunity from a check-supplied CostHint (no Cost Explorer lookup, no fixture fallback). */
function fromCostHint(f: Finding, attribution: BillingAttribution, currency: string): CostOpportunity {
  // Live scans: CostHints are verified USD list prices. Demo fixtures keep the display currency.
  if (attribution.source === "cost-explorer") currency = LIST_PRICE_CURRENCY;
  const h = f.costHint!;
  const unknown = h.monthlyCost === null;
  const current = unknown ? 0 : round2(h.monthlyCost!);
  const saving = unknown ? 0 : round2(current * (h.savingPercent / 100));
  return {
    id: `opp-${f.id}`,
    resource: {
      arn: f.resourceArn,
      id: resourceIdFromFinding(f),
      type: f.resourceType ?? "AWS::Unknown",
      accountId: f.accountId,
      ...(f.accountName ? { accountName: f.accountName } : {}),
      region: f.region,
      tags: { ...(f.tags ?? {}) },
    },
    economics: {
      currentMonthlyCost: current,
      estimatedMonthlySaving: saving,
      estimatedAnnualSaving: round2(saving * 12),
      savingPercent: h.savingPercent,
      currency,
      ...(unknown ? { savingUnknown: true } : {}),
      basis: h.basis,
    },
    analysis: { category: h.category, confidence: h.confidence, risk: h.risk, effort: h.effort, lookbackDays: h.lookbackDays },
    evidence: asEvidenceArray(f.evidence),
    recommendation: {
      summary: f.title,
      reasoning: typeof f.evidence === "string" ? f.evidence : f.evidence.summary,
      implementation: f.fixGuidance,
    },
    checkId: f.checkId,
    status: f.status,
  };
}

export function findingToCostOpportunity(
  f: Finding,
  attribution: BillingAttribution,
  currency: string
): CostOpportunity | null {
  if (!isCostOpportunitySource(f)) return null;
  if (f.costHint) return fromCostHint(f, attribution, currency);

  const profile = profileFor(f);
  const resourceId = resourceIdFromFinding(f);
  const costHit = lookupResourceCost(
    attribution,
    resourceId,
    profile.fixtureFallback
  );
  const currentMonthlyCost = round2(
    costHit?.monthlyCost ?? profile.fixtureFallback
  );
  const estimatedMonthlySaving = round2(
    currentMonthlyCost * (profile.savingPercent / 100)
  );
  const estimatedAnnualSaving = round2(estimatedMonthlySaving * 12);
  // A Cost Explorer hit is in the unit Cost Explorer reported; a live list-price
  // fallback is USD. Demo fixtures keep the configured display currency.
  const oppCurrency =
    attribution.source !== "cost-explorer"
      ? currency
      : costHit && attribution.byResourceId.size > 0 && normaliseResourceId(resourceId).some((k) => attribution.byResourceId.has(k))
        ? attribution.unit ?? currency
        : LIST_PRICE_CURRENCY;

  return {
    id: `opp-${f.id}`,
    resource: {
      arn: f.resourceArn,
      id: resourceId,
      type: f.resourceType ?? "AWS::Unknown",
      accountId: f.accountId,
      ...(f.accountName ? { accountName: f.accountName } : {}),
      region: f.region,
      tags: { ...(f.tags ?? {}) },
    },
    economics: {
      currentMonthlyCost,
      estimatedMonthlySaving,
      estimatedAnnualSaving,
      savingPercent: profile.savingPercent,
      currency: oppCurrency,
    },
    analysis: {
      category: profile.category,
      confidence: profile.confidence,
      risk: profile.risk,
      effort: profile.effort,
      lookbackDays: profile.lookbackDays,
    },
    evidence: asEvidenceArray(f.evidence),
    recommendation: {
      summary: f.title,
      reasoning:
        typeof f.evidence === "string" ? f.evidence : f.evidence.summary,
      implementation: f.fixGuidance,
    },
    checkId: f.checkId,
    status: f.status,
  };
}

export function enrichCostOpportunities(
  findings: Finding[],
  attribution: BillingAttribution,
  currency: string
): CostOpportunity[] {
  const out: CostOpportunity[] = [];
  for (const f of findings) {
    const opp = findingToCostOpportunity(f, attribution, currency);
    if (opp) out.push(opp);
  }
  return out;
}
