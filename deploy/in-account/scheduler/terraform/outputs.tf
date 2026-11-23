output "trigger_function_name" {
  value       = aws_lambda_function.trigger.function_name
  description = "Invoke manually with {\"job\":\"alerts\"} to test."
}

output "schedules" {
  value = [for s in aws_scheduler_schedule.job : s.name]
}
