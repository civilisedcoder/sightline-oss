variable "slack_webhook_url" {
  type        = string
  sensitive   = true
  description = "Slack incoming webhook URL (write-only on sightline_notification_channel; never stored in state)."
}
