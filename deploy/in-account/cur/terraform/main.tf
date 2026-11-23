# Sightline billing backbone (in-account): CUR 2.0 via AWS Data Exports → S3 →
# Glue crawler → Athena workgroup, plus a READ-ONLY query policy for the
# Sightline role. Apply in the payer/management account with region us-east-1.

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}
data "aws_region" "current" {}

locals {
  account   = data.aws_caller_identity.current.account_id
  partition = data.aws_partition.current.partition
  region    = data.aws_region.current.region
  bucket    = "sightline-cur-${local.account}"
  db        = "sightline_cur"
  columns = join(", ", [
    "bill_billing_period_start_date", "bill_payer_account_id", "line_item_usage_account_id",
    "line_item_usage_start_date", "line_item_usage_end_date", "line_item_product_code",
    "line_item_usage_type", "line_item_operation", "line_item_line_item_type", "line_item_resource_id",
    "line_item_usage_amount", "line_item_unblended_cost", "line_item_net_unblended_cost",
    "line_item_currency_code", "product_region_code", "product_servicecode", "pricing_term", "pricing_unit",
    "reservation_effective_cost", "savings_plan_savings_plan_effective_cost", "resource_tags", "cost_category",
  ])
}

resource "aws_s3_bucket" "cur" {
  bucket = local.bucket
  lifecycle { prevent_destroy = true }
}

resource "aws_s3_bucket_public_access_block" "cur" {
  bucket                  = aws_s3_bucket.cur.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "cur" {
  bucket = aws_s3_bucket.cur.id
  rule { object_ownership = "BucketOwnerEnforced" }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "cur" {
  bucket = aws_s3_bucket.cur.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}

resource "aws_s3_bucket_versioning" "cur" {
  bucket = aws_s3_bucket.cur.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_lifecycle_configuration" "cur" {
  bucket = aws_s3_bucket.cur.id
  rule {
    id     = "athena-results"
    status = "Enabled"
    filter { prefix = "athena-results/" }
    expiration { days = var.athena_results_retention_days }
  }
  rule {
    id     = "old-versions"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration { noncurrent_days = 30 }
  }
  dynamic "rule" {
    for_each = var.retention_days > 0 ? [1] : []
    content {
      id     = "export-retention"
      status = "Enabled"
      filter { prefix = "exports/" }
      expiration { days = var.retention_days }
    }
  }
}

data "aws_iam_policy_document" "bucket" {
  statement {
    sid     = "AllowDataExportsDelivery"
    actions = ["s3:PutObject", "s3:GetBucketPolicy"]
    principals {
      type        = "Service"
      identifiers = ["bcm-data-exports.amazonaws.com", "billingreports.amazonaws.com"]
    }
    resources = [aws_s3_bucket.cur.arn, "${aws_s3_bucket.cur.arn}/*"]
    condition {
      test     = "StringLike"
      variable = "aws:SourceArn"
      values = [
        "arn:${local.partition}:cur:us-east-1:${local.account}:definition/*",
        "arn:${local.partition}:bcm-data-exports:us-east-1:${local.account}:export/*",
      ]
    }
    condition {
      test     = "StringLike"
      variable = "aws:SourceAccount"
      values   = [local.account]
    }
  }
  statement {
    sid     = "DenyInsecureTransport"
    effect  = "Deny"
    actions = ["s3:*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    resources = [aws_s3_bucket.cur.arn, "${aws_s3_bucket.cur.arn}/*"]
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "cur" {
  bucket = aws_s3_bucket.cur.id
  policy = data.aws_iam_policy_document.bucket.json
}

resource "aws_bcmdataexports_export" "cur" {
  depends_on = [aws_s3_bucket_policy.cur]
  export {
    name        = var.export_name
    description = "Sightline CUR 2.0 (daily, resource IDs, Parquet)"
    data_query {
      query_statement = "SELECT ${local.columns} FROM COST_AND_USAGE_REPORT"
      table_configurations = {
        COST_AND_USAGE_REPORT = {
          BILLING_VIEW_ARN                      = "arn:${local.partition}:billing::${local.account}:billingview/primary"
          TIME_GRANULARITY                      = "DAILY"
          INCLUDE_RESOURCES                     = "TRUE"
          INCLUDE_MANUAL_DISCOUNT_COMPATIBILITY = "FALSE"
          INCLUDE_SPLIT_COST_ALLOCATION_DATA    = "FALSE"
        }
      }
    }
    destination_configurations {
      s3_destination {
        s3_bucket = aws_s3_bucket.cur.bucket
        s3_prefix = "exports"
        s3_region = local.region
        s3_output_configurations {
          overwrite   = "OVERWRITE_REPORT"
          format      = "PARQUET"
          compression = "PARQUET"
          output_type = "CUSTOM"
        }
      }
    }
    refresh_cadence { frequency = "SYNCHRONOUS" }
  }
}

resource "aws_glue_catalog_database" "cur" {
  name        = local.db
  description = "Sightline CUR 2.0 table (created by the crawler)"
}

data "aws_iam_policy_document" "crawler_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["glue.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "crawler" {
  name_prefix        = "sightline-cur-crawler-"
  assume_role_policy = data.aws_iam_policy_document.crawler_assume.json
}

resource "aws_iam_role_policy_attachment" "crawler_service" {
  role       = aws_iam_role.crawler.name
  policy_arn = "arn:${local.partition}:iam::aws:policy/service-role/AWSGlueServiceRole"
}

resource "aws_iam_role_policy" "crawler_read" {
  role = aws_iam_role.crawler.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["s3:GetObject"], Resource = "${aws_s3_bucket.cur.arn}/exports/*" },
      { Effect = "Allow", Action = ["s3:ListBucket"], Resource = aws_s3_bucket.cur.arn },
    ]
  })
}

resource "aws_glue_crawler" "cur" {
  name          = "${var.export_name}-crawler"
  role          = aws_iam_role.crawler.arn
  database_name = aws_glue_catalog_database.cur.name
  table_prefix  = "cur_"
  schedule      = "cron(0 6 * * ? *)"
  s3_target {
    path = "s3://${aws_s3_bucket.cur.bucket}/exports/${var.export_name}/data/"
  }
  schema_change_policy {
    update_behavior = "UPDATE_IN_DATABASE"
    delete_behavior = "LOG"
  }
  configuration = jsonencode({
    Version       = 1.0
    Grouping      = { TableGroupingPolicy = "CombineCompatibleSchemas" }
    CrawlerOutput = { Partitions = { AddOrUpdateBehavior = "InheritFromTable" } }
  })
}

resource "aws_athena_workgroup" "cur" {
  name          = "sightline-cur"
  description   = "Sightline read-only CUR queries"
  force_destroy = true
  configuration {
    enforce_workgroup_configuration    = true
    publish_cloudwatch_metrics_enabled = true
    bytes_scanned_cutoff_per_query     = var.bytes_scanned_cutoff
    result_configuration {
      output_location = "s3://${aws_s3_bucket.cur.bucket}/athena-results/"
      encryption_configuration { encryption_option = "SSE_S3" }
    }
  }
}

# Read-only query access for Sightline. The only object writes are Athena
# query results into the workgroup's own results prefix (required by Athena).
data "aws_iam_policy_document" "sightline_cur_read" {
  statement {
    sid       = "AthenaQueryInWorkgroup"
    actions   = ["athena:StartQueryExecution", "athena:GetQueryExecution", "athena:GetQueryResults", "athena:StopQueryExecution", "athena:GetWorkGroup"]
    resources = [aws_athena_workgroup.cur.arn]
  }
  statement {
    sid     = "GlueCatalogRead"
    actions = ["glue:GetDatabase", "glue:GetTable", "glue:GetTables", "glue:GetPartition", "glue:GetPartitions"]
    resources = [
      "arn:${local.partition}:glue:${local.region}:${local.account}:catalog",
      "arn:${local.partition}:glue:${local.region}:${local.account}:database/${local.db}",
      "arn:${local.partition}:glue:${local.region}:${local.account}:table/${local.db}/*",
    ]
  }
  statement {
    sid       = "ReadExports"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.cur.arn}/exports/*"]
  }
  statement {
    sid       = "ListBucket"
    actions   = ["s3:ListBucket", "s3:GetBucketLocation"]
    resources = [aws_s3_bucket.cur.arn]
  }
  statement {
    sid       = "AthenaResults"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"]
    resources = ["${aws_s3_bucket.cur.arn}/athena-results/*"]
  }
}

resource "aws_iam_policy" "sightline_cur_read" {
  name_prefix = "SightlineCurRead-"
  description = "Sightline read-only CUR 2.0 query access"
  policy      = data.aws_iam_policy_document.sightline_cur_read.json
}

resource "aws_iam_role_policy_attachment" "sightline" {
  count      = var.sightline_role_name == "" ? 0 : 1
  role       = var.sightline_role_name
  policy_arn = aws_iam_policy.sightline_cur_read.arn
}
