variable "role_name" {
  type        = string
  description = "Name of the Sightline in-account scanner IAM role"
  default     = "SightlineInAccountScanner"
}

variable "trusted_principal_arn" {
  type        = string
  description = "Principal ARN allowed to assume the scanner role"
}

variable "org_member_role_name" {
  type        = string
  description = "Optional. Member role name (e.g. SightlineReadOnly) to enable AWS Organizations scans from this management / delegated-admin account. Empty = single-account only."
  default     = ""

  validation {
    condition     = var.org_member_role_name == "" || can(regex("^[\\w+=,.@-]{1,64}$", var.org_member_role_name))
    error_message = "org_member_role_name must be a valid IAM role name or empty."
  }
}

variable "bedrock_model_id" {
  type        = string
  description = "Optional, off by default. Bedrock model / inference profile id for Sightline's AI explainer (SIGHTLINE_LLM_PROVIDER=bedrock). Adds bedrock:InvokeModel (authorises Converse) on this model only. Empty = no Bedrock access."
  default     = ""

  validation {
    condition     = can(regex("^[A-Za-z0-9._:/-]*$", var.bedrock_model_id))
    error_message = "bedrock_model_id must be a Bedrock model or inference profile id, or empty."
  }
}

variable "bedrock_extra_model_arns" {
  type        = list(string)
  description = "Optional extra model ARNs for bedrock:InvokeModel (e.g. foundation-model ARNs behind a cross-region inference profile)."
  default     = []
}

variable "secrets_kms_key_arn" {
  type        = string
  description = "Optional, off by default. KMS key ARN for encrypting Sightline's stored secrets at rest (SIGHTLINE_KMS_KEY_ID). Adds kms:GenerateDataKey/kms:Decrypt on this key only (encryption context app=sightline). Empty = no KMS access."
  default     = ""

  validation {
    condition     = can(regex("^(arn:aws[a-z-]*:kms:[a-z0-9-]+:[0-9]{12}:key/[A-Za-z0-9-]+)?$", var.secrets_kms_key_arn))
    error_message = "secrets_kms_key_arn must be a KMS key ARN or empty."
  }
}

variable "tags" {
  type        = map(string)
  description = "Tags applied to the IAM role"
  default = {
    Application = "sightline"
    Mode        = "in-account"
  }
}

variable "iac_plan_role_arns" {
  type        = list(string)
  description = "Optional. ARNs of customer read-only Terraform plan roles (IaC agent Phase 2). Adds sts:AssumeRole on exactly these roles, session name sightline-iac-plan only. Empty = no plan."
  default     = []

  validation {
    condition     = alltrue([for a in var.iac_plan_role_arns : can(regex("^arn:aws[a-z-]*:iam::[0-9]{12}:role/[\\w+=,.@/-]{1,512}$", a))])
    error_message = "iac_plan_role_arns must be IAM role ARNs."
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
