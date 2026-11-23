variable "sightline_role_name" {
  description = "Existing Sightline read-only role to attach the policy to (empty = don't attach)."
  type        = string
  default     = ""
}

variable "flow_log_group_pattern" {
  description = "CloudWatch Logs group name or pattern with flow logs (e.g. /vpc/*). Empty = no Logs Insights access."
  type        = string
  default     = ""
}

variable "flow_log_bucket" {
  description = "S3 bucket with delivered flow logs (S3 or Athena source). Empty = no S3 access."
  type        = string
  default     = ""
}

variable "athena_workgroup" {
  description = "Athena workgroup for the flow-log table (Athena source). Empty = no Athena access."
  type        = string
  default     = ""
}

variable "flow_log_glue_database" {
  description = "Glue database holding the flow-log table (Athena source)."
  type        = string
  default     = ""
}
