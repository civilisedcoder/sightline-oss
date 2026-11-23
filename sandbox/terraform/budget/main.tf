terraform {
  required_version = ">= 1.5.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

# AWS Budgets is a global service; the API endpoint is us-east-1.
provider "aws" {
  region  = "us-east-1"
  profile = var.aws_profile == "" ? null : var.aws_profile
}

variable "aws_profile" {
  type        = string
  description = "Optional AWS CLI profile used for setup. Empty = default credential chain."
  default     = ""
}

variable "name_prefix" {
  type    = string
  default = "sightline-sbx"
}

variable "monthly_limit_usd" {
  type        = number
  description = "Monthly cost budget in USD."
  default     = 10
}

variable "alert_email" {
  type        = string
  description = "Email address that receives budget alerts."

  validation {
    condition     = can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", var.alert_email))
    error_message = "alert_email must be a valid email address."
  }
}

variable "scope_to_sandbox_tag" {
  type        = bool
  description = "true = only count costs tagged Project=sightline-sandbox (needs the tag activated as a cost allocation tag). false = whole account (safer backstop)."
  default     = false
}

resource "aws_budgets_budget" "sandbox" {
  name         = "${var.name_prefix}-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_limit_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  dynamic "cost_filter" {
    for_each = var.scope_to_sandbox_tag ? [1] : []
    content {
      name   = "TagKeyValue"
      values = ["user:Project$sightline-sandbox"]
    }
  }

  dynamic "notification" {
    for_each = [50, 80, 100]
    content {
      comparison_operator        = "GREATER_THAN"
      threshold                  = notification.value
      threshold_type             = "PERCENTAGE"
      notification_type          = "ACTUAL"
      subscriber_email_addresses = [var.alert_email]
    }
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.alert_email]
  }
}

output "budget_name" {
  value = aws_budgets_budget.sandbox.name
}
