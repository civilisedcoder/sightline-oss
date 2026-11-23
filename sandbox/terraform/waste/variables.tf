variable "region" {
  type        = string
  description = "Region for the sandbox waste resources."
  default     = "eu-west-2"
}

variable "aws_profile" {
  type        = string
  description = "Optional AWS CLI profile used for setup (admin). Empty = default credential chain."
  default     = ""
}

variable "name_prefix" {
  type        = string
  description = "Prefix for resource names."
  default     = "sightline-sbx"
}

variable "ebs_size_gib" {
  type        = number
  description = "Size of the unattached gp3 volume (keep small)."
  default     = 1

  validation {
    condition     = var.ebs_size_gib >= 1 && var.ebs_size_gib <= 8
    error_message = "ebs_size_gib must be between 1 and 8."
  }
}

variable "enable_idle_alb" {
  type        = bool
  description = "COSTS MONEY: creates an idle internet-facing ALB with an empty target group. Estimate ~$16-20+/month in eu-west-2 (hourly charge plus LCUs). Default off."
  default     = false
}

variable "enable_idle_nat" {
  type        = bool
  description = "COSTS MONEY: creates an idle NAT gateway (and its Elastic IP). Estimate ~$32-37+/month in eu-west-2 (hourly charge plus per-GB processing). Default off."
  default     = false
}

# --- RDS / ECS / EKS / EC2 sandbox toggles (all COST MONEY, default off) ------
# Rough eu-west-2 list prices; destroy right after scanning.

variable "enable_idle_ec2" {
  type        = bool
  description = "COSTS MONEY: one t3.nano with no public IP (~$0.006/hour). Exercises ec2.idle-instances."
  default     = false
}

variable "enable_rds" {
  type        = bool
  description = "COSTS MONEY: db.t4g.micro PostgreSQL, 20 GiB gp2, single-AZ, no final snapshot, deletion protection off (~$0.02/hour + storage), plus one manual snapshot."
  default     = false
}

variable "enable_ecs" {
  type        = bool
  description = "Creates an ECS cluster and a Fargate service at desiredCount 0 attached to an ip target group on the idle ALB (needs enable_idle_alb). Itself ~$0."
  default     = false
}

variable "enable_eks" {
  type        = bool
  description = "COSTS MONEY: EKS control plane with no nodes ($0.10/hour standard; $0.60/hour on an extended-support version)."
  default     = false
}

variable "eks_version" {
  type        = string
  description = "Kubernetes version for the sandbox EKS cluster. An extended-support version exercises eks.extended-support-versions (+$0.50/hour)."
  default     = "1.34"
}

variable "enable_stopped_ec2" {
  type        = bool
  description = "COSTS MONEY (EBS only while stopped): one t3.nano created and then stopped, with an 8 GiB gp3 root volume (~$0.74/month storage). Exercises ec2.stopped-instances-with-ebs."
  default     = false
}
