variable "export_name" {
  description = "Data Exports export name (also the S3 sub-prefix)."
  type        = string
  default     = "sightline-cur"
}

variable "sightline_role_name" {
  description = "Existing Sightline read-only role to attach the CUR read policy to (empty = don't attach)."
  type        = string
  default     = ""
}

variable "retention_days" {
  description = "Expire export objects after N days (0 = keep)."
  type        = number
  default     = 0
}

variable "athena_results_retention_days" {
  type    = number
  default = 7
}

variable "bytes_scanned_cutoff" {
  description = "Athena per-query scan guardrail in bytes."
  type        = number
  default     = 10737418240
}
