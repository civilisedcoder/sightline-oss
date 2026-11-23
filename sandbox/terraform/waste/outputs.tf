output "region" {
  value = var.region
}

output "ebs_volume_id" {
  description = "Expect: ec2.unattached-ebs-volumes"
  value       = aws_ebs_volume.unattached.id
}

output "ebs_snapshot_id" {
  description = "Expect: ec2.old-ebs-snapshots, but only once the snapshot is 90+ days old"
  value       = aws_ebs_snapshot.snap.id
}

output "eip_allocation_id" {
  description = "Expect: ec2.unassociated-elastic-ips"
  value       = aws_eip.unassociated.allocation_id
}

output "eip_public_ip" {
  value = aws_eip.unassociated.public_ip
}

output "alb_arn" {
  description = "Expect: elbv2.idle-application-load-balancers (zero registered targets)"
  value       = var.enable_idle_alb ? aws_lb.idle[0].arn : null
}

output "alb_name" {
  value = var.enable_idle_alb ? aws_lb.idle[0].name : null
}

output "nat_gateway_id" {
  description = "Expect: ec2.idle-nat-gateways, once the NAT is 14+ days old"
  value       = var.enable_idle_nat ? aws_nat_gateway.idle[0].id : null
}

# ESTIMATES ONLY, from AWS public on-demand list prices for eu-west-2 (London),
# rounded, USD, ~730 hours/month, excluding tax, free tier and credits.
# Check https://aws.amazon.com/pricing/ for current prices.
output "estimated_monthly_cost_usd" {
  description = "Rough estimate, not a quote."
  value = {
    ebs_gp3_volume = format("~%.2f (%d GiB x ~0.09/GiB-month)", var.ebs_size_gib * 0.09, var.ebs_size_gib)
    ebs_snapshot   = "~0.00-0.05 (billed on stored blocks; a blank volume stores almost nothing)"
    elastic_ip     = "~3.65 (public IPv4 ~0.005/hour)"
    idle_alb       = var.enable_idle_alb ? "~16-20+ (hourly charge + minimum LCU)" : "0 (disabled)"
    idle_nat       = var.enable_idle_nat ? "~32-37+ (hourly charge + per-GB processing; includes its EIP)" : "0 (disabled)"
    total_default  = "~3.75-4/month with ALB and NAT off"
  }
}

output "ec2_instance_id" {
  description = "Expect: ec2.idle-instances (needs 14 days, or SIGHTLINE_EC2_IDLE_LOOKBACK_HOURS for a low-confidence short lookback)"
  value       = var.enable_idle_ec2 ? aws_instance.idle[0].id : null
}

output "rds_instance_id" {
  description = "Expect: rds.gp2-storage now; rds.stopped-instances once stopped; rds.idle-instances after 14 days"
  value       = var.enable_rds ? aws_db_instance.sbx[0].identifier : null
}

output "rds_snapshot_id" {
  description = "Expect: rds.old-manual-snapshots only after 90 days"
  value       = var.enable_rds ? aws_db_snapshot.manual[0].db_snapshot_identifier : null
}

output "ecs_service_name" {
  description = "Expect: ecs.zero-desired-with-load-balancer"
  value       = var.enable_ecs ? aws_ecs_service.zero[0].name : null
}

output "eks_cluster_name" {
  description = "Expect: eks.empty-clusters (+ eks.extended-support-versions on an extended version)"
  value       = var.enable_eks ? aws_eks_cluster.empty[0].name : null
}

output "stopped_ec2_instance_id" {
  description = "Expect: ec2.stopped-instances-with-ebs"
  value       = var.enable_stopped_ec2 ? aws_instance.stopped[0].id : null
}
