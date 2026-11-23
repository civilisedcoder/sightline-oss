output "member_role_arn" {
  description = "Role Sightline assumes in this member account"
  value       = aws_iam_role.member.arn
}

output "member_role_name" {
  value = aws_iam_role.member.name
}
