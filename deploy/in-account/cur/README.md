# Sightline CUR 2.0 billing backbone (in-account)

Creates, **in your account**, the data path Sightline's cost explorer reads:

```
AWS Data Exports (CUR 2.0, daily, resource IDs, Parquet)
  → s3://sightline-cur-<account>/exports/<export>/data/BILLING_PERIOD=YYYY-MM/
  → Glue crawler (daily 06:00 UTC) → table sightline_cur.cur_data
  → Athena workgroup sightline-cur (results in the same bucket, 7-day expiry, 10 GB/query cutoff)
```

Deploy it in the **payer (management) account** for organisation-wide data, in **us-east-1** (Data Exports is a us-east-1 service).

## CloudFormation

```bash
aws cloudformation deploy --region us-east-1 \
  --stack-name sightline-cur \
  --template-file cloudformation/sightline-cur.yaml \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides SightlineRoleName=SightlineReadOnly
aws cloudformation describe-stacks --region us-east-1 --stack-name sightline-cur --query 'Stacks[0].Outputs'
```

## Terraform

```hcl
provider "aws" { region = "us-east-1" }

module "sightline_cur" {
  source              = "./deploy/in-account/cur/terraform"
  sightline_role_name = "SightlineReadOnly" # or "" and attach output read_policy_arn yourself
}
```

## Then

1. The first export arrives within 24 hours. Start the crawler once (`aws glue start-crawler --name sightline-cur-crawler`) or wait for the daily schedule.
2. In Sightline: **AWS → Setup guide → Test permissions → CUR 2.0 billing data**, or **AWS → Settings**. Paste `GlueDatabase`, `GlueTable` (`cur_data`), `AthenaWorkgroup` and `Region`, then click **Test CUR query**. In-account deployments can use the `SightlineEnv` output as environment variables instead.
3. Open **AWS → Cost explorer**. The source badge shows "CUR 2.0 (Athena)".

## What Sightline is allowed to do

| Permission | Scope | Why |
|---|---|---|
| `athena:StartQueryExecution/GetQueryExecution/GetQueryResults/StopQueryExecution/GetWorkGroup` | `workgroup/sightline-cur` only | run SELECT queries |
| `glue:GetDatabase/GetTable(s)/GetPartition(s)` | `sightline_cur` database and its tables | read the schema |
| `s3:GetObject` | `exports/*` | Athena reads the Parquet files |
| `s3:ListBucket`, `s3:GetBucketLocation` | the CUR bucket | Athena planning |
| `s3:PutObject/GetObject` | `athena-results/*` only | Athena writes query results (required by Athena; expires after 7 days) |

Sightline never creates, changes or deletes the export, crawler, tables or workgroup. Only you deploy that infrastructure. The SQL Sightline sends is built from an allow-list of columns with bound parameters. The bucket blocks public access, enforces TLS and uses SSE-S3. Export objects are retained (the bucket has `DeletionPolicy: Retain` / `prevent_destroy`).

**Cost:** S3 storage for the Parquet files, about $0.44 per crawler DPU-hour (a few minutes a day), and Athena at $5 per TB scanned (partition-pruned daily queries on small accounts are fractions of a cent).
