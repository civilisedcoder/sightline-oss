output "glue_database" { value = aws_glue_catalog_database.cur.name }
output "glue_table" {
  description = "Created by the crawler after the first export lands."
  value       = "cur_data"
}
output "athena_workgroup" { value = aws_athena_workgroup.cur.name }
output "region" { value = local.region }
output "bucket" { value = aws_s3_bucket.cur.bucket }
output "crawler_name" { value = aws_glue_crawler.cur.name }
output "read_policy_arn" { value = aws_iam_policy.sightline_cur_read.arn }
output "sightline_env" {
  description = "Environment for an in-account Sightline deployment."
  value       = "SIGHTLINE_CUR_DATABASE=${aws_glue_catalog_database.cur.name} SIGHTLINE_CUR_TABLE=cur_data SIGHTLINE_CUR_WORKGROUP=${aws_athena_workgroup.cur.name} SIGHTLINE_CUR_REGION=${local.region}"
}
