# Sightline network flow cost (opt-in): read-only VPC topology and VPC Flow Logs.
# One managed policy; creates no flow logs, tables, buckets or workgroups.
data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}
data "aws_region" "current" {}

locals {
  account   = data.aws_caller_identity.current.account_id
  partition = data.aws_partition.current.partition
  region    = data.aws_region.current.region
  athena    = var.athena_workgroup != "" && var.flow_log_glue_database != ""
}

data "aws_iam_policy_document" "network_flow_read" {
  # Describe/Get calls have no resource-level permissions.
  statement {
    sid = "NetworkTopologyRead"
    actions = [
      "ec2:DescribeNetworkInterfaces",
      "ec2:DescribeSubnets",
      "ec2:DescribeRouteTables",
      "ec2:DescribeNatGateways",
      "ec2:DescribeVpcEndpoints",
      "ec2:DescribeFlowLogs",
      "ec2:DescribeManagedPrefixLists",
      "ec2:GetManagedPrefixListEntries",
    ]
    resources = ["*"]
  }

  dynamic "statement" {
    for_each = var.flow_log_group_pattern == "" ? [] : [1]
    content {
      sid       = "FlowLogsInsightsQuery"
      actions   = ["logs:StartQuery"]
      resources = ["arn:${local.partition}:logs:${local.region}:${local.account}:log-group:${var.flow_log_group_pattern}"]
    }
  }
  dynamic "statement" {
    for_each = var.flow_log_group_pattern == "" ? [] : [1]
    content {
      sid       = "FlowLogsInsightsResults"
      actions   = ["logs:GetQueryResults", "logs:StopQuery"]
      resources = ["*"]
    }
  }

  dynamic "statement" {
    for_each = var.flow_log_bucket == "" ? [] : [1]
    content {
      sid       = "FlowLogsList"
      actions   = ["s3:ListBucket"]
      resources = ["arn:${local.partition}:s3:::${var.flow_log_bucket}"]
      condition {
        test     = "StringLike"
        variable = "s3:prefix"
        values   = ["*AWSLogs/${local.account}/vpcflowlogs/*", "*AWSLogs/aws-account-id=${local.account}/aws-service=vpcflowlogs/*"]
      }
    }
  }
  dynamic "statement" {
    for_each = var.flow_log_bucket == "" ? [] : [1]
    content {
      sid     = "FlowLogsRead"
      actions = ["s3:GetObject"]
      resources = [
        "arn:${local.partition}:s3:::${var.flow_log_bucket}/*AWSLogs/${local.account}/vpcflowlogs/*",
        "arn:${local.partition}:s3:::${var.flow_log_bucket}/*AWSLogs/aws-account-id=${local.account}/aws-service=vpcflowlogs/*",
      ]
    }
  }
  dynamic "statement" {
    for_each = var.flow_log_bucket == "" ? [] : [1]
    content {
      sid       = "FlowLogsBucketLocation"
      actions   = ["s3:GetBucketLocation"]
      resources = ["arn:${local.partition}:s3:::${var.flow_log_bucket}"]
    }
  }

  dynamic "statement" {
    for_each = local.athena ? [1] : []
    content {
      sid       = "FlowLogsAthenaQuery"
      actions   = ["athena:StartQueryExecution", "athena:GetQueryExecution", "athena:GetQueryResults", "athena:StopQueryExecution", "athena:GetWorkGroup"]
      resources = ["arn:${local.partition}:athena:${local.region}:${local.account}:workgroup/${var.athena_workgroup}"]
    }
  }
  dynamic "statement" {
    for_each = local.athena ? [1] : []
    content {
      sid     = "FlowLogsGlueRead"
      actions = ["glue:GetDatabase", "glue:GetTable", "glue:GetPartition", "glue:GetPartitions"]
      resources = [
        "arn:${local.partition}:glue:${local.region}:${local.account}:catalog",
        "arn:${local.partition}:glue:${local.region}:${local.account}:database/${var.flow_log_glue_database}",
        "arn:${local.partition}:glue:${local.region}:${local.account}:table/${var.flow_log_glue_database}/*",
      ]
    }
  }
}

resource "aws_iam_policy" "network_flow_read" {
  name        = "SightlineNetworkFlowRead"
  description = "Sightline network flow cost - read-only VPC topology and VPC Flow Logs"
  policy      = data.aws_iam_policy_document.network_flow_read.json
}

resource "aws_iam_role_policy_attachment" "network_flow_read" {
  count      = var.sightline_role_name == "" ? 0 : 1
  role       = var.sightline_role_name
  policy_arn = aws_iam_policy.network_flow_read.arn
}

output "policy_arn" {
  value = aws_iam_policy.network_flow_read.arn
}
