/**
 * Read-only permission probes for "Test connection". Each probe makes one
 * cheap List/Describe/Get call with the assumed role and maps the outcome to
 * pass/fail with a fix hint. Pure runner (`runProbes`) + AWS-backed defs.
 * Nothing here writes to AWS.
 */
import type { ProbeResult } from "./state";

export interface ProbeDef {
  id: string;
  label: string;
  actions: string[];
  module: "aws" | "llm";
  required: boolean;
  /** Only when the scope is organisation. */
  orgOnly?: boolean;
  hint: string;
  run: () => Promise<void>;
}

const ACCESS_DENIED = /AccessDenied|UnauthorizedOperation|not authorized|AuthorizationError|AccessDeniedException/i;
const CE_DISABLED = /not enabled for cost explorer|DataUnavailable|has not been enabled|enable Cost Explorer/i;

export function classifyProbeError(err: unknown): "denied" | "ce-disabled" | "other" {
  const e = err as { name?: string; message?: string };
  const text = `${e?.name ?? ""} ${e?.message ?? String(err)}`;
  if (CE_DISABLED.test(text)) return "ce-disabled";
  if (ACCESS_DENIED.test(text)) return "denied";
  return "other";
}

/** Short, safe error text (no ARNs/account ids echoed back verbatim). */
function safeDetail(err: unknown): string {
  const msg = (err as { message?: string })?.message ?? String(err);
  return msg.replace(/arn:aws[\w-]*:[^\s"']+/g, "[arn]").replace(/\b\d{12}\b/g, "[account]").slice(0, 200);
}

export async function runProbes(defs: ProbeDef[], opts: { scope: "account" | "organization" }): Promise<ProbeResult[]> {
  return Promise.all(
    defs.map(async (d): Promise<ProbeResult> => {
      const base = { id: d.id, label: d.label, actions: d.actions, required: d.required };
      if (d.orgOnly && opts.scope !== "organization") return { ...base, status: "skipped", detail: "Only needed for organisation scans." };
      try {
        await d.run();
        return { ...base, status: "pass" };
      } catch (err) {
        const kind = classifyProbeError(err);
        if (kind === "ce-disabled")
          return { ...base, status: "fail", detail: "Cost Explorer is not enabled for this account yet.", hint: CE_ENABLE_HINT };
        return { ...base, status: "fail", detail: kind === "denied" ? "Access denied." : safeDetail(err), hint: d.hint };
      }
    })
  );
}

export const CE_ENABLE_HINT =
  "Open Billing and Cost Management → Cost Explorer and choose “Launch Cost Explorer” (management/payer account). Data can take up to 24 hours to appear; Sightline falls back to list-price estimates until then.";

export const TAG_ACTIVATION_GUIDE =
  "Billing and Cost Management → Cost allocation tags → select your user-defined tags (e.g. app, team, customer) and choose Activate. Tag your Bedrock application inference profiles with the same keys. Activated tags appear in Cost Explorer within 24 hours and only apply to usage from then on.";

/** Permission catalogue shown in the wizard (also used by the demo). */
export const AWS_PERMISSION_CATALOGUE: Omit<ProbeDef, "run">[] = [
  { id: "ec2", label: "EC2 / EBS inventory", actions: ["ec2:DescribeVolumes", "ec2:DescribeAddresses", "ec2:DescribeSnapshots", "ec2:DescribeNatGateways", "ec2:DescribeRegions"], module: "aws", required: true, hint: "Add the SightlineReadOnlyCostIdleResources and RegionDiscovery statements (docs/saas-customer-permissions.json)." },
  { id: "elb", label: "Load balancers", actions: ["elasticloadbalancing:DescribeLoadBalancers", "elasticloadbalancing:DescribeTargetGroups"], module: "aws", required: true, hint: "Add elasticloadbalancing:Describe* read actions to the role." },
  { id: "cloudwatch", label: "CloudWatch metrics", actions: ["cloudwatch:GetMetricData", "cloudwatch:ListMetrics"], module: "aws", required: true, hint: "Add cloudwatch:GetMetricData and cloudwatch:ListMetrics." },
  { id: "ce", label: "Cost Explorer", actions: ["ce:GetCostAndUsage", "ce:GetDimensionValues"], module: "aws", required: false, hint: "Add ce:GetCostAndUsage, ce:GetCostAndUsageWithResources and ce:GetDimensionValues." },
  { id: "security", label: "Security posture (IAM, S3, Access Analyzer)", actions: ["iam:GetAccountSummary", "s3:ListAllMyBuckets", "access-analyzer:ListAnalyzers"], module: "aws", required: false, hint: "Add the IAM hygiene, S3 public access block and Access Analyzer read statements." },
  { id: "containers-db", label: "RDS, ECS and EKS inventory", actions: ["rds:DescribeDBInstances", "rds:DescribeDBSnapshots", "ecs:ListClusters", "ecs:DescribeServices", "eks:ListClusters", "eks:DescribeClusterVersions"], module: "aws", required: false, hint: "Add the RDS / ECS / EKS read-only actions from docs/saas-customer-permissions.json." },
  { id: "logs", label: "CloudWatch Logs (log retention check)", actions: ["logs:DescribeLogGroups", "logs:ListTagsForResource"], module: "aws", required: false, hint: "Add logs:DescribeLogGroups and logs:ListTagsForResource (read-only) for the log-retention check (docs/saas-customer-permissions.json)." },
  { id: "organizations", label: "Organizations discovery", actions: ["organizations:DescribeOrganization", "organizations:ListAccounts"], module: "aws", required: true, orgOnly: true, hint: "Use the management or delegated-admin account role with docs/org-account-policy.json." },
];

export const BEDROCK_PERMISSION_CATALOGUE: Omit<ProbeDef, "run">[] = [
  { id: "bedrock-models", label: "Bedrock models", actions: ["bedrock:ListFoundationModels"], module: "llm", required: true, hint: "Add bedrock:ListFoundationModels (read-only)." },
  { id: "bedrock-profiles", label: "Inference profiles + tags (attribution)", actions: ["bedrock:ListInferenceProfiles", "bedrock:GetInferenceProfile", "bedrock:ListTagsForResource"], module: "llm", required: true, hint: "Add bedrock:ListInferenceProfiles, GetInferenceProfile and ListTagsForResource." },
  { id: "bedrock-metrics", label: "Bedrock token metrics", actions: ["cloudwatch:ListMetrics"], module: "llm", required: true, hint: "Add cloudwatch:ListMetrics (namespace AWS/Bedrock)." },
  { id: "bedrock-ce", label: "Bedrock spend (Cost Explorer)", actions: ["ce:GetCostAndUsage"], module: "llm", required: false, hint: "Add ce:GetCostAndUsage and enable Cost Explorer (management/payer account)." },
];
