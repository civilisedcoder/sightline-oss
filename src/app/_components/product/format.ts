import { HIGH_CONFIDENCE_THRESHOLD, type CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import type { Evidence } from "@/lib/scan-engine/types";
import { currencyLocale, currencySymbol } from "@/lib/currency";

export function money(value: number | undefined, currency = "USD", digits = 2): string {
  if (value === undefined || !Number.isFinite(value)) return "—";
  return `${currencySymbol(currency)}${value.toLocaleString(currencyLocale(currency), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

/** Monthly saving for display: "Unknown" when no verified price exists (never a fake 0). */
export function savingText(o: Pick<CostOpportunity, "economics">, currency = o.economics.currency): string {
  return o.economics.savingUnknown ? "Unknown" : money(o.economics.estimatedMonthlySaving, currency);
}

export function evidenceSummary(e: Evidence): string {
  return typeof e === "string" ? e : e.summary;
}

export type ConfidenceBand = "high" | "medium" | "low";

/** "high" uses the same threshold as costSummary.highConfidenceMonthlySaving. */
export function confidenceBand(c: number): ConfidenceBand {
  if (c >= HIGH_CONFIDENCE_THRESHOLD) return "high";
  if (c >= 0.65) return "medium";
  return "low";
}

export function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

export function categoryLabel(c: CostOpportunity["analysis"]["category"]): string {
  return (
    {
      idle: "Idle resources",
      rightsize: "Rightsizing",
      architecture: "Architecture",
      commitment: "Commitments",
      storage: "Storage",
      "ai-spend": "AI spend",
    } as const
  )[c] ?? c;
}

export function sumBy<T>(items: T[], key: (t: T) => string, value: (t: T) => number) {
  const m = new Map<string, number>();
  for (const i of items) m.set(key(i), (m.get(key(i)) ?? 0) + value(i));
  return [...m.entries()].map(([label, total]) => ({ label, total })).sort((a, b) => b.total - a.total);
}

export function duration(ms: number | undefined): string {
  if (ms === undefined) return "—";
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} m ${Math.round(s % 60)} s`;
}

/** Human-readable names for check ids (the id stays visible in small print). */
const CHECK_LABELS: Record<string, string> = {
  "ec2.unattached-ebs-volumes": "Unattached EBS volumes",
  "ec2.old-ebs-snapshots": "Old EBS snapshots",
  "ec2.unassociated-elastic-ips": "Unassociated Elastic IPs",
  "ec2.idle-nat-gateways": "Idle NAT gateways",
  "elbv2.idle-application-load-balancers": "Idle Application Load Balancers",
  "s3.public-access-block": "S3 Block Public Access",
  "iam.root-mfa": "Root user MFA",
  "iam.access-analyzer.active-findings": "IAM Access Analyzer findings",
  "ai-spend.bedrock-model-swap": "Bedrock model tier",
  "ai-spend.bedrock": "AI Spend (Bedrock)",
  "rds.idle-instances": "Idle RDS instances",
  "rds.stopped-instances": "Stopped RDS instances",
  "rds.old-manual-snapshots": "Old manual RDS snapshots",
  "rds.previous-generation-classes": "RDS previous-generation classes",
  "rds.gp2-storage": "RDS gp2 storage",
  "rds.multi-az-non-prod": "Multi-AZ on non-prod RDS",
  "ecs.zero-desired-with-load-balancer": "ECS services at 0 with load balancers",
  "ecs.overprovisioned-services": "Overprovisioned ECS services",
  "ecs.fargate-spot-candidates": "Fargate Spot candidates",
  "ecs.empty-clusters-with-instances": "Empty ECS clusters with EC2 instances",
  "eks.empty-clusters": "EKS clusters with no nodes",
  "eks.extended-support-versions": "EKS extended-support versions",
  "eks.idle-node-groups": "Idle EKS node groups",
  "eks.previous-generation-node-groups": "EKS previous-gen node groups",
  "ec2.idle-instances": "Idle EC2 instances",
  "ec2.stopped-instances-with-ebs": "Stopped EC2 instances (EBS billed)",
  "ec2.previous-generation-instances": "EC2 previous-gen instances",
  "ec2.oversized-instances": "Oversized EC2 instances",
};

export function checkLabel(checkId: string): string {
  return CHECK_LABELS[checkId] ?? checkId;
}

/**
 * Lookback shown for a finding. State-based checks (an unattached volume, an
 * unassociated IP) are evaluated on the resource's current state, so there is
 * no metric window to show.
 */
export function lookbackLabel(days: number): string {
  return days > 0 ? `${days} days of metrics` : "Current state";
}
