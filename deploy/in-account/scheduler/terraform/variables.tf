variable "name" {
  description = "Prefix for the Lambda, roles and schedules."
  type        = string
  default     = "sightline-scheduler"
}

variable "sightline_url" {
  description = "Base URL of your Sightline deployment."
  type        = string
  validation {
    condition     = can(regex("^https?://[^\\s/]+(/[^\\s]*)?$", var.sightline_url))
    error_message = "sightline_url must be an http(s) URL."
  }
}

variable "cron_secret_parameter_name" {
  description = "SSM SecureString holding the same value as SIGHTLINE_CRON_SECRET (32+ chars). Create it outside Terraform so the value never lands in state."
  type        = string
  default     = "/sightline/cron-secret"
}

variable "cron_secret_kms_key_arn" {
  description = "Customer-managed KMS key for the parameter (null = aws/ssm)."
  type        = string
  default     = null
}

variable "scan_schedule" {
  type    = string
  default = "cron(0 5 * * ? *)"
}

variable "alerts_schedule" {
  description = "Each run can make up to ~7 Cost Explorer requests (~$0.01 each) when anomaly/budget rules exist."
  type        = string
  default     = "cron(0 7 * * ? *)"
}

variable "digest_schedule" {
  description = "Daily check; the digest is only sent on the weekday chosen in Admin → Notifications."
  type        = string
  default     = "cron(0 8 * * ? *)"
}

variable "schedule_timezone" {
  type    = string
  default = "UTC"
}

variable "schedule_state" {
  type    = string
  default = "ENABLED"
  validation {
    condition     = contains(["ENABLED", "DISABLED"], var.schedule_state)
    error_message = "ENABLED or DISABLED."
  }
}

variable "subnet_ids" {
  description = "Private subnets if Sightline is only reachable inside a VPC."
  type        = list(string)
  default     = []
}

variable "security_group_ids" {
  type    = list(string)
  default = []
}

variable "tags" {
  type    = map(string)
  default = {}
}

variable "iac_schedule" {
  description = "How often to check Sightline's IaC pull requests for merges and closes (read-only git host calls). Skipped when the IaC agent is paused or no PR is open."
  type        = string
  default     = "rate(1 hour)"
}
