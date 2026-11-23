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
    sid     = "AllowTrustedPrincipal"
    effect  = "Allow"
    actions = ["sts:AssumeRole"]

    principals {
      type        = "AWS"
      identifiers = [var.trusted_principal_arn]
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

# Optional: AWS Organizations scanning from the management / delegated-admin
# account. Enabled when org_member_role_name is set. Read-only discovery plus
# sts:AssumeRole on the member role, restricted to accounts in the same org.
data "aws_iam_policy_document" "org_scan" {
  count = var.org_member_role_name == "" ? 0 : 1

  statement {
    sid    = "OrganizationsDiscoveryRead"
    effect = "Allow"
    actions = [
      "organizations:DescribeOrganization",
      "organizations:ListAccounts",
      "organizations:ListAccountsForParent",
      "organizations:ListChildren",
    ]
    resources = ["*"]
  }

  statement {
    sid       = "AssumeMemberRoleInOrg"
    effect    = "Allow"
    actions   = ["sts:AssumeRole"]
    resources = ["arn:${data.aws_partition.current.partition}:iam::*:role/${var.org_member_role_name}"]

    condition {
      test     = "StringEquals"
      variable = "aws:ResourceOrgID"
      values   = ["$${aws:PrincipalOrgID}"]
    }
  }
}

data "aws_partition" "current" {}

data "aws_caller_identity" "current" {}

# Optional, off by default: Bedrock for the AI explainer (not scanning).
# Converse is authorised by bedrock:InvokeModel; scoped to the configured model.
data "aws_iam_policy_document" "bedrock_explainer" {
  count = var.bedrock_model_id == "" ? 0 : 1

  statement {
    sid     = "InvokeConfiguredModelOnly"
    effect  = "Allow"
    actions = ["bedrock:InvokeModel"]
    resources = concat(
      [
        "arn:${data.aws_partition.current.partition}:bedrock:*::foundation-model/${var.bedrock_model_id}",
        "arn:${data.aws_partition.current.partition}:bedrock:*:${data.aws_caller_identity.current.account_id}:inference-profile/${var.bedrock_model_id}",
      ],
      var.bedrock_extra_model_arns,
    )
  }
}

# Optional, off by default: KMS envelope encryption of Sightline's stored
# secrets (SIGHTLINE_KMS_KEY_ID). Scoped to one key and context app=sightline.
data "aws_iam_policy_document" "secrets_kms" {
  count = var.secrets_kms_key_arn == "" ? 0 : 1

  statement {
    sid       = "EnvelopeEncryptSightlineSecretsOnly"
    effect    = "Allow"
    actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
    resources = [var.secrets_kms_key_arn]

    condition {
      test     = "StringEquals"
      variable = "kms:EncryptionContext:app"
      values   = ["sightline"]
    }
  }
}

resource "aws_iam_role" "scanner" {
  name               = var.role_name
  description        = "Sightline read-only in-account scanner"
  assume_role_policy = data.aws_iam_policy_document.assume.json
  tags               = var.tags
}

resource "aws_iam_role_policy" "readonly_scan" {
  name   = "SightlineReadOnlyScan"
  role   = aws_iam_role.scanner.id
  policy = data.aws_iam_policy_document.readonly_scan.json
}

resource "aws_iam_role_policy" "org_scan" {
  count  = var.org_member_role_name == "" ? 0 : 1
  name   = "SightlineOrgScan"
  role   = aws_iam_role.scanner.id
  policy = data.aws_iam_policy_document.org_scan[0].json
}

resource "aws_iam_role_policy" "bedrock_explainer" {
  count  = var.bedrock_model_id == "" ? 0 : 1
  name   = "SightlineBedrockExplainer"
  role   = aws_iam_role.scanner.id
  policy = data.aws_iam_policy_document.bedrock_explainer[0].json
}

resource "aws_iam_role_policy" "secrets_kms" {
  count  = var.secrets_kms_key_arn == "" ? 0 : 1
  name   = "SightlineSecretsKms"
  role   = aws_iam_role.scanner.id
  policy = data.aws_iam_policy_document.secrets_kms[0].json
}

# Optional, off by default: IaC agent Phase 2 read-only plan. sts:AssumeRole on
# the listed customer plan roles only, with the session name Sightline uses.
# The plan role's own trust policy also requires the ExternalId (SaaS).
data "aws_iam_policy_document" "iac_plan" {
  count = length(var.iac_plan_role_arns) == 0 ? 0 : 1

  statement {
    sid       = "AssumeIacPlanRolesOnly"
    effect    = "Allow"
    actions   = ["sts:AssumeRole"]
    resources = var.iac_plan_role_arns

    condition {
      test     = "StringEquals"
      variable = "sts:RoleSessionName"
      values   = ["sightline-iac-plan"]
    }
  }
}

resource "aws_iam_role_policy" "iac_plan" {
  count  = length(var.iac_plan_role_arns) == 0 ? 0 : 1
  name   = "SightlineIacPlanAssume"
  role   = aws_iam_role.scanner.id
  policy = data.aws_iam_policy_document.iac_plan[0].json
}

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
  role   = aws_iam_role.scanner.id
  policy = data.aws_iam_policy_document.bedrock_invocation_logs[0].json
}
