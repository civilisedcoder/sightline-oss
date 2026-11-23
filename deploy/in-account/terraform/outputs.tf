output "scanner_role_arn" {
  description = "IAM role ARN for Sightline in-account scans"
  value       = aws_iam_role.scanner.arn
}

output "scanner_role_name" {
  value = aws_iam_role.scanner.name
}

output "mode_hint" {
  value = "Run Sightline inside this account with ambient credentials from this role (credentialMode=in-account or local)."
}

output "org_member_role_name" {
  description = "Member role assumed in each org account (empty when org scanning is disabled)"
  value       = var.org_member_role_name
}

output "bedrock_model_id" {
  description = "Bedrock model the AI explainer may invoke (empty when Bedrock access is disabled)"
  value       = var.bedrock_model_id
}
