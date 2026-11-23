variable "member_role_name" {
  type        = string
  description = "Role name Sightline assumes in every member account (org connection member role name)"
  default     = "SightlineReadOnly"
}

variable "trusted_org_role_arn" {
  type        = string
  description = "ARN of the Sightline org role in the management or delegated-admin account"
}

variable "external_id" {
  type        = string
  description = "External ID of the Sightline org connection. Pass via TF_VAR_external_id or a secret store; never commit it."
  sensitive   = true

  validation {
    condition     = length(var.external_id) >= 8
    error_message = "external_id must be at least 8 characters."
  }
}

variable "tags" {
  type        = map(string)
  description = "Tags applied to the IAM role"
  default = {
    Application = "sightline"
    Mode        = "org-member"
  }
}

variable "bedrock_invocation_log_bucket" {
  type        = string
  description = "Optional, off by default. S3 bucket receiving Bedrock model invocation logs (a * pattern is allowed). Adds bedrock:GetModelInvocationLoggingConfiguration, s3:ListBucket under the log prefix and s3:GetObject on AWSLogs/<this account>/BedrockModelInvocationLogs/* only; large-body data/ objects are denied. Add kms:Decrypt yourself for SSE-KMS buckets. Empty = no access."
  default     = ""

  validation {
    condition     = can(regex("^[a-z0-9.*-]{0,63}$", var.bedrock_invocation_log_bucket))
    error_message = "bedrock_invocation_log_bucket must be an S3 bucket name (or pattern) or empty."
  }
}
