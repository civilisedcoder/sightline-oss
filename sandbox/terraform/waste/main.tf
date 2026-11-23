# Deliberately wasteful but cheap resources for testing Sightline's cost checks.
# Everything is tagged Project=sightline-sandbox, ManagedBy=terraform.
# Nothing here is attached to anything else; `terraform destroy` removes it all.

locals {
  tags = {
    Project   = "sightline-sandbox"
    ManagedBy = "terraform"
  }
  need_vpc = var.enable_idle_alb || var.enable_idle_nat || var.enable_idle_ec2 || var.enable_stopped_ec2 || var.enable_rds || var.enable_ecs || var.enable_eks
}

data "aws_availability_zones" "available" {
  state = "available"
}

# --- ec2.unattached-ebs-volumes -------------------------------------------
resource "aws_ebs_volume" "unattached" {
  availability_zone = data.aws_availability_zones.available.names[0]
  size              = var.ebs_size_gib
  type              = "gp3"
  encrypted         = true

  tags = {
    Name = "${var.name_prefix}-unattached-gp3"
  }
}

# --- ec2.old-ebs-snapshots --------------------------------------------------
# Sightline only flags snapshots older than 90 days (OLD_SNAPSHOT_AGE_DAYS).
# This snapshot will NOT be flagged until ~90 days after creation. It is here
# so the check runs against a real snapshot and to verify it is not a false
# positive in the meantime.
resource "aws_ebs_snapshot" "snap" {
  volume_id = aws_ebs_volume.unattached.id

  tags = {
    Name = "${var.name_prefix}-snapshot"
  }
}

# --- ec2.unassociated-elastic-ips -------------------------------------------
resource "aws_eip" "unassociated" {
  domain = "vpc"

  tags = {
    Name = "${var.name_prefix}-unassociated-eip"
  }
}

# --- Minimal VPC (only when ALB or NAT is enabled) ---------------------------
resource "aws_vpc" "sbx" {
  count                = local.need_vpc ? 1 : 0
  cidr_block           = "10.42.0.0/16"
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = {
    Name = "${var.name_prefix}-vpc"
  }
}

resource "aws_internet_gateway" "sbx" {
  count  = local.need_vpc ? 1 : 0
  vpc_id = aws_vpc.sbx[0].id

  tags = {
    Name = "${var.name_prefix}-igw"
  }
}

resource "aws_subnet" "public" {
  count                   = local.need_vpc ? 2 : 0
  vpc_id                  = aws_vpc.sbx[0].id
  cidr_block              = cidrsubnet("10.42.0.0/16", 8, count.index)
  availability_zone       = data.aws_availability_zones.available.names[count.index]
  map_public_ip_on_launch = false

  tags = {
    Name = "${var.name_prefix}-public-${count.index}"
  }
}

resource "aws_route_table" "public" {
  count  = local.need_vpc ? 1 : 0
  vpc_id = aws_vpc.sbx[0].id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.sbx[0].id
  }

  tags = {
    Name = "${var.name_prefix}-public-rt"
  }
}

resource "aws_route_table_association" "public" {
  count          = local.need_vpc ? 2 : 0
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public[0].id
}

# --- elbv2.idle-application-load-balancers (optional) ------------------------
resource "aws_security_group" "alb" {
  count       = var.enable_idle_alb ? 1 : 0
  name        = "${var.name_prefix}-alb"
  description = "Sightline sandbox idle ALB (no ingress)"
  vpc_id      = aws_vpc.sbx[0].id

  tags = {
    Name = "${var.name_prefix}-alb"
  }
}

resource "aws_lb" "idle" {
  count              = var.enable_idle_alb ? 1 : 0
  name               = "${var.name_prefix}-idle-alb"
  load_balancer_type = "application"
  internal           = false
  security_groups    = [aws_security_group.alb[0].id]
  subnets            = aws_subnet.public[*].id

  tags = {
    Name = "${var.name_prefix}-idle-alb"
  }
}

resource "aws_lb_target_group" "empty" {
  count       = var.enable_idle_alb ? 1 : 0
  name        = "${var.name_prefix}-empty-tg"
  port        = 80
  protocol    = "HTTP"
  target_type = "instance"
  vpc_id      = aws_vpc.sbx[0].id
}

resource "aws_lb_listener" "http" {
  count             = var.enable_idle_alb ? 1 : 0
  load_balancer_arn = aws_lb.idle[0].arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.empty[0].arn
  }
}

# --- ec2.idle-nat-gateways (optional) ---------------------------------------
resource "aws_eip" "nat" {
  count  = var.enable_idle_nat ? 1 : 0
  domain = "vpc"

  tags = {
    Name = "${var.name_prefix}-nat-eip"
  }
}

resource "aws_nat_gateway" "idle" {
  count         = var.enable_idle_nat ? 1 : 0
  allocation_id = aws_eip.nat[0].id
  subnet_id     = aws_subnet.public[0].id

  tags = {
    Name = "${var.name_prefix}-idle-nat"
  }

  depends_on = [aws_internet_gateway.sbx]
}
