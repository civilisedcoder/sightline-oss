# Sightline member-account role for AWS Organizations scans.
# Apply once per member account (e.g. via a provider alias per account, or a
# Terraform-driven account factory). For org-wide rollout, the CloudFormation
# StackSet template (../../cloudformation/sightline-member-role.yaml) is
# usually simpler.

terraform {
  required_version = ">= 1.3"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 5.0"
    }
  }
}

data "aws_iam_policy_document" "assume" {
  statement {
    sid     = "SightlineOrgMemberAssumeRole"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "AWS"
      identifiers = [var.trusted_org_role_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "sts:ExternalId"
      values   = [var.external_id]
    }
  }
}

data "aws_iam_policy_document" "readonly_scan" {
  statement {
    sid    = "AccessAnalyzerRead"
    effect = "Allow"
    actions = [
      "access-analyzer:ListAnalyzers",
      "access-analyzer:ListFindings",
      "access-analyzer:GetAnalyzer",
      "access-analyzer:GetFinding",
    ]
    resources = ["*"]
  }

  statement {
    sid    = "S3PublicAccessBlockRead"
    effect = "Allow"
    actions = [
      "s3:ListAllMyBuckets",
      "s3:GetBucketPublicAccessBlock",
      "s3:GetBucketLocation",
    ]
    resources = ["*"]
  }

  statement {
    sid    = "IamHygieneRead"
    effect = "Allow"
    actions = [
      "iam:GetAccountSummary",
      "iam:ListUsers",
      "iam:ListAccessKeys",
      "iam:GetAccessKeyLastUsed",
    ]
    resources = ["*"]
  }

  statement {
    sid    = "CostIdleResourcesRead"
    effect = "Allow"
    actions = [
      "ec2:DescribeVolumes",
      "ec2:DescribeSnapshots",
      "ec2:DescribeAddresses",
      "ec2:DescribeNatGateways",
      "elasticloadbalancing:DescribeLoadBalancers",
      "elasticloadbalancing:DescribeTargetGroups",
      "elasticloadbalancing:DescribeTargetHealth",
      "rds:DescribeDBInstances",
      "logs:DescribeLogGroups",
      "logs:ListTagsForResource",
      "rds:DescribeDBSnapshots",
      "ecs:ListClusters",
      "ecs:DescribeClusters",
      "ecs:ListServices",
      "ecs:DescribeServices",
      "ecs:ListTagsForResource",
      "eks:ListClusters",
      "eks:DescribeCluster",
      "eks:ListNodegroups",
      "eks:DescribeNodegroup",
      "eks:ListFargateProfiles",
      "eks:DescribeClusterVersions",
      "ec2:DescribeInstances",
      "cloudwatch:GetMetricData",
    ]
    resources = ["*"]
  }

  statement {
    sid       = "RegionDiscoveryRead"
    effect    = "Allow"
    actions   = ["ec2:DescribeRegions"]
    resources = ["*"]
  }

  statement {
    sid    = "CostExplorerRead"
    effect = "Allow"
    actions = [
      "ce:GetCostAndUsage",
      "ce:GetCostAndUsageWithResources",
      "ce:GetDimensionValues",
      "ce:GetAnomalies",
      "ce:GetAnomalyMonitors",
      "ce:GetSavingsPlansPurchaseRecommendation",
      "ce:GetReservationPurchaseRecommendation",
      "ce:GetSavingsPlansCoverage",
      "ce:GetSavingsPlansUtilization",
      "ce:GetReservationCoverage",
      "ce:GetReservationUtilization",
      "budgets:ViewBudget",
    ]
    resources = ["*"]
  }

  # AI Spend (Bedrock): model catalog, application inference profiles + tags, token metric discovery. No InvokeModel.
  statement {
    sid    = "AiSpendBedrockRead"
    effect = "Allow"
    actions = [
      "bedrock:ListFoundationModels",
      "bedrock:ListInferenceProfiles",
      "bedrock:GetInferenceProfile",
      "bedrock:ListTagsForResource",
      "cloudwatch:ListMetrics",
    ]
    resources = ["*"]
  }

  statement {
    sid       = "StsIdentity"
    effect    = "Allow"
    actions   = ["sts:GetCallerIdentity"]
    resources = ["*"]
  }
}

resource "aws_iam_role" "member" {
  name                 = var.member_role_name
  description          = "Sightline read-only member-account scanner (AWS Organizations)"
  assume_role_policy   = data.aws_iam_policy_document.assume.json
  max_session_duration = 3600
  tags                 = var.tags
}

resource "aws_iam_role_policy" "readonly_scan" {
  name   = "SightlineReadOnlyScan"
  role   = aws_iam_role.member.id
  policy = data.aws_iam_policy_document.readonly_scan.json
}

data "aws_partition" "current" {}

data "aws_caller_identity" "current" {}

# Optional, off by default: Bedrock model invocation logs for per-request cost
# attribution. Read-only; scoped to this account's log prefix in one bucket.
data "aws_iam_policy_document" "bedrock_invocation_logs" {
  count = var.bedrock_invocation_log_bucket == "" ? 0 : 1

  statement {
    sid       = "BedrockInvocationLoggingConfigRead"
    effect    = "Allow"
    actions   = ["bedrock:GetModelInvocationLoggingConfiguration"]
    resources = ["*"]
  }

  statement {
    sid       = "BedrockInvocationLogsList"
    effect    = "Allow"
    actions   = ["s3:ListBucket"]
    resources = ["arn:${data.aws_partition.current.partition}:s3:::${var.bedrock_invocation_log_bucket}"]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["*AWSLogs/${data.aws_caller_identity.current.account_id}/BedrockModelInvocationLogs/*"]
    }
  }

  statement {
    sid       = "BedrockInvocationLogsRead"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["arn:${data.aws_partition.current.partition}:s3:::${var.bedrock_invocation_log_bucket}/*AWSLogs/${data.aws_caller_identity.current.account_id}/BedrockModelInvocationLogs/*"]
  }

  statement {
    sid       = "NeverReadLargeBodyObjects"
    effect    = "Deny"
    actions   = ["s3:GetObject"]
    resources = ["arn:${data.aws_partition.current.partition}:s3:::${var.bedrock_invocation_log_bucket}/*BedrockModelInvocationLogs/*/data/*"]
  }
}

resource "aws_iam_role_policy" "bedrock_invocation_logs" {
  count  = var.bedrock_invocation_log_bucket == "" ? 0 : 1
  name   = "SightlineBedrockInvocationLogsRead"
  role   = aws_iam_role.member.id
  policy = data.aws_iam_policy_document.bedrock_invocation_logs[0].json
}
