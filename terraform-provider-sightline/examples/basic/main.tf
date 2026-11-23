terraform {
  required_providers {
    sightline = {
      source  = "civilisedcoder/sightline"
      version = ">= 0.1.0"
    }
  }
}

# Prefer env vars in real use:
#   export SIGHTLINE_HOST=https://sightline.example.com
#   export SIGHTLINE_API_KEY=slk_…
provider "sightline" {
  # host    = "https://sightline.example.com"
  # api_key = var.sightline_api_key
}

resource "sightline_virtual_tag" "team" {
  key           = "team"
  default_value = "(unallocated)"
  backfill      = true

  rules = [
    {
      value = "platform"
      conditions = [
        {
          dim     = "tag"
          tag_key = "Team"
          op      = "in"
          values  = ["platform", "plat"]
        }
      ]
    },
    {
      value = "security"
      conditions = [
        {
          dim    = "account"
          op     = "in"
          values = ["111122223333"]
        }
      ]
    },
    {
      value  = "data"
      filter = "costs.service LIKE 'Amazon%' AND tags.Team LIKE 'data-%'"
    }
  ]
}

resource "sightline_report" "by_service" {
  name     = "Last 30 days by service"
  params   = "groupBy=service&metric=unblended"
  chart    = "stacked"
  folder   = "FinOps"
  forecast = true

  range = {
    kind = "last-days"
    days = 30
  }
}

resource "sightline_report" "mtd_by_team" {
  name   = "MTD by virtual team"
  params = "groupBy=vtag&vtag=${sightline_virtual_tag.team.id}&metric=unblended"
  chart  = "stacked"

  range = {
    kind = "month-to-date"
  }
}

# Filter language (docs/filter-language.md): checked at plan time.
resource "sightline_report" "prod_non_ec2" {
  name   = "Prod outside EC2"
  params = "groupBy=service&metric=unblended"
  filter = "tags.env = 'prod' AND NOT costs.service = 'AmazonEC2'"
  chart  = "stacked"

  range = {
    kind = "month-to-date"
  }
}

resource "sightline_budget" "prod_compute" {
  name          = "Prod compute"
  amount        = 900
  alert_percent = 80

  scope = {
    kind       = "filter"
    values     = []
    expression = "costs.service IN ('AmazonEC2', 'AmazonECS') AND tags.env = 'prod'"
  }
}

resource "sightline_budget" "whole_bill" {
  name          = "Whole AWS bill"
  amount        = 400
  alert_percent = 80

  scope = {
    kind   = "total"
    values = []
  }
}

# AI spend (reconciled LLM usage) for one team: OpenAI/Anthropic/Cursor bills,
# attributed by telemetry; Bedrock stays on the AWS bill and is never added twice.
resource "sightline_budget" "payments_ai" {
  name          = "Payments AI spend"
  amount        = 2000
  alert_percent = 80

  scope = {
    kind   = "ai_team"
    values = ["payments"]
  }
}

resource "sightline_budget" "team_ml" {
  name          = "Team ml"
  amount        = 60
  alert_percent = 75

  scope = {
    kind    = "tag"
    tag_key = "team"
    values  = ["ml"]
  }
}


resource "sightline_dashboard" "finops" {
  name = "FinOps overview"

  widgets = [
    {
      kind      = "report"
      report_id = sightline_report.by_service.id
    },
    {
      kind      = "report"
      report_id = sightline_report.mtd_by_team.id
    },
    {
      kind      = "unit-cost"
      metric_id = sightline_unit_metric.orders.id
    },
  ]
}

# Cost per order for the platform team. Terraform owns the definition; a
# nightly job pushes daily values with POST /api/v1/unit-metrics/<id>/points.
resource "sightline_unit_metric" "orders" {
  name   = "Orders"
  unit   = "order"
  source = "api"

  scope = {
    filters = {
      vtag = ["platform"]
    }
    vtag_id = sightline_virtual_tag.team.id
  }
}

# Cost per ALB request, read from CloudWatch (sync runs from the UI only).
resource "sightline_unit_metric" "alb_requests" {
  name   = "ALB requests"
  unit   = "request"
  source = "cloudwatch"

  cloudwatch = {
    region      = "eu-west-2"
    namespace   = "AWS/ApplicationELB"
    metric_name = "RequestCount"
    stat        = "Sum"
    dimensions = [
      { name = "LoadBalancer", value = "app/web/0123456789abcdef" },
    ]
  }

  scope = {
    filters = {
      service = ["Elastic Load Balancing"]
    }
  }
}

# Channel secrets (url / signing_secret / smtp_password) are write-only and
# never land in Terraform state. Prefer env / a secret store over literals.
resource "sightline_notification_channel" "finops_slack" {
  name = "FinOps Slack"
  kind = "slack"
  url  = var.slack_webhook_url
}

resource "sightline_notification_rule" "big_anomalies" {
  event       = "anomaly"
  channel_ids = [sightline_notification_channel.finops_slack.id]
  min_amount  = 50
  severities  = ["medium", "high"]
}

resource "sightline_notification_rule" "budget_over" {
  event       = "budget.over"
  channel_ids = [sightline_notification_channel.finops_slack.id]
}

# A non-AWS cost source. Terraform owns the provider; load its FOCUS CSV
# exports with POST /api/v1/custom-providers/<id>/imports (or the UI).
# Destroying it deletes all of its imported cost data.
resource "sightline_custom_provider" "datadog" {
  name        = "Datadog"
  currency    = "USD"
  description = "Monthly FOCUS export from Datadog Cloud Cost"

  lifecycle {
    prevent_destroy = true
  }
}

resource "sightline_budget" "datadog" {
  name   = "Datadog monthly"
  amount = 1500

  scope = {
    kind   = "provider"
    values = [sightline_custom_provider.datadog.name]
  }
}
