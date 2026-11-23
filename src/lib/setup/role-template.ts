/**
 * Read-only customer role helpers: ExternalId generation, CloudFormation
 * quick-create link and a Terraform snippet. Pure (except randomness).
 */
import { randomBytes } from "crypto";
import type { DeploymentMode } from "./state";

/** 32 hex chars; AWS allows 2–1224 chars of [\w+=,.@:/-]. */
export function generateExternalId(): string {
  return `sl-${randomBytes(16).toString("hex")}`;
}

export const ROLE_TEMPLATE_PATH = "deploy/customer-role/sightline-read-only-role.yaml";
/** Dedicated, Bedrock-only role for the LLM module (independent of the AWS module's role). */
export const LLM_ROLE_TEMPLATE_PATH = "deploy/llm-bedrock-role/sightline-bedrock-read-only-role.yaml";

/**
 * CloudFormation console quick-create link. Needs the template hosted at an
 * https URL (SIGHTLINE_CFN_TEMPLATE_URL);
 * returns null when not configured so the UI falls back to "download template".
 */
export function quickCreateUrl(input: {
  mode: DeploymentMode;
  templateUrl?: string;
  region: string;
  externalId?: string;
  scannerPrincipalArn?: string;
  stackName?: string;
}): string | null {
  if (!input.templateUrl || !/^https:\/\//.test(input.templateUrl)) return null;
  const params = new URLSearchParams({ templateURL: input.templateUrl, stackName: input.stackName ?? "SightlineReadOnly" });
  // Same read-only role in both modes; only the trusted scanner principal differs
  // (Sightline's SaaS principal, or the task/instance role running Sightline in-account).
  if (input.externalId) params.set("param_ExternalId", input.externalId);
  if (input.scannerPrincipalArn) params.set("param_ScannerPrincipalArn", input.scannerPrincipalArn);
  return `https://${encodeURIComponent(input.region)}.console.aws.amazon.com/cloudformation/home?region=${encodeURIComponent(input.region)}#/stacks/quickcreate?${params.toString()}`;
}

const READ_ONLY_ACTIONS = [
  "sts:GetCallerIdentity",
  "ec2:DescribeVolumes", "ec2:DescribeSnapshots", "ec2:DescribeAddresses", "ec2:DescribeNatGateways", "ec2:DescribeRegions",
  "elasticloadbalancing:DescribeLoadBalancers", "elasticloadbalancing:DescribeTargetGroups", "elasticloadbalancing:DescribeTargetHealth",
  "rds:DescribeDBInstances", "rds:DescribeDBSnapshots", "logs:DescribeLogGroups", "logs:ListTagsForResource", "ecs:ListClusters", "ecs:DescribeClusters", "ecs:ListServices", "ecs:DescribeServices", "ecs:ListTagsForResource", "eks:ListClusters", "eks:DescribeCluster", "eks:ListNodegroups", "eks:DescribeNodegroup", "eks:ListFargateProfiles", "eks:DescribeClusterVersions", "ec2:DescribeInstances",
  "cloudwatch:GetMetricData", "cloudwatch:ListMetrics",
  "ce:GetCostAndUsage", "ce:GetCostAndUsageWithResources", "ce:GetDimensionValues",
  "ce:GetAnomalies", "ce:GetAnomalyMonitors", "ce:GetSavingsPlansPurchaseRecommendation", "ce:GetReservationPurchaseRecommendation",
  "ce:GetSavingsPlansCoverage", "ce:GetSavingsPlansUtilization", "ce:GetReservationCoverage", "ce:GetReservationUtilization", "budgets:ViewBudget",
  "iam:GetAccountSummary", "iam:ListUsers", "iam:ListAccessKeys", "iam:GetAccessKeyLastUsed",
  "s3:ListAllMyBuckets", "s3:GetBucketPublicAccessBlock", "s3:GetBucketLocation",
  "access-analyzer:ListAnalyzers", "access-analyzer:ListFindings", "access-analyzer:GetAnalyzer",
];
export const BEDROCK_READ_ACTIONS = ["bedrock:ListFoundationModels", "bedrock:ListInferenceProfiles", "bedrock:GetInferenceProfile", "bedrock:ListTagsForResource"];

/** LLM module (Bedrock source) role: Bedrock listing, Bedrock metrics and Bedrock spend. No InvokeModel. */
export const LLM_BEDROCK_ROLE_ACTIONS = [
  "sts:GetCallerIdentity",
  ...BEDROCK_READ_ACTIONS,
  "cloudwatch:ListMetrics",
  "cloudwatch:GetMetricData",
  "ce:GetCostAndUsage",
  "ce:GetDimensionValues",
];

/** Every action is a List/Describe/Get read. Exported for tests. */
export function roleActions(includeBedrock: boolean): string[] {
  return includeBedrock ? [...READ_ONLY_ACTIONS, ...BEDROCK_READ_ACTIONS] : [...READ_ONLY_ACTIONS];
}

/** Terraform for the SaaS read-only role. The ExternalId is passed as a variable, not hard-coded. */
export function terraformSnippet(input: { scannerPrincipalArn: string; includeBedrock: boolean; roleName?: string; actions?: string[] }): string {
  const actions = (input.actions ?? roleActions(input.includeBedrock)).map((a) => `      "${a}",`).join("\n");
  return `variable "sightline_external_id" {
  type      = string
  sensitive = true
  # Paste the External ID shown in Sightline setup (terraform.tfvars or TF_VAR_sightline_external_id).
}

resource "aws_iam_role" "sightline_read_only" {
  name = "${input.roleName ?? "SightlineReadOnly"}"
  description = "Sightline read-only (List/Describe/Get only)"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { AWS = "${input.scannerPrincipalArn}" }
      Action    = "sts:AssumeRole"
      Condition = { StringEquals = { "sts:ExternalId" = var.sightline_external_id } }
    }]
  })
}

resource "aws_iam_role_policy" "sightline_read_only" {
  name = "${input.roleName ?? "SightlineReadOnly"}"
  role = aws_iam_role.sightline_read_only.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
${actions}
      ]
      Resource = "*"
    }]
  })
}

output "sightline_role_arn" { value = aws_iam_role.sightline_read_only.arn }
`;
}

/** Terraform for the LLM module's dedicated Bedrock role. */
export function llmTerraformSnippet(scannerPrincipalArn: string): string {
  return terraformSnippet({ scannerPrincipalArn, includeBedrock: true, roleName: "SightlineBedrockReadOnly", actions: LLM_BEDROCK_ROLE_ACTIONS }).replace(/sightline_read_only/g, "sightline_bedrock_read_only");
}
