# Optional RDS / ECS / EKS / EC2 resources for live-testing Sightline's checks.
# Everything is off by default and tagged Project=sightline-sandbox. The RDS,
# ECS and EKS resources are tagged Environment=dev so non-prod checks can match.

locals {
  dev_tags = { Environment = "dev" }
}

# --- Idle EC2 (negative control) --------------------------------------------
data "aws_ssm_parameter" "al2023" {
  count = var.enable_idle_ec2 || var.enable_stopped_ec2 ? 1 : 0
  name  = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
}

resource "aws_instance" "idle" {
  count                       = var.enable_idle_ec2 ? 1 : 0
  ami                         = data.aws_ssm_parameter.al2023[0].value
  instance_type               = "t3.nano"
  subnet_id                   = aws_subnet.public[0].id
  associate_public_ip_address = false
  metadata_options { http_tokens = "required" }
  root_block_device {
    volume_size = 8
    volume_type = "gp3"
    encrypted   = true
  }
  tags = { Name = "${var.name_prefix}-idle-ec2" }
}

# --- Stopped EC2 (EBS still billed) -----------------------------------------
resource "aws_instance" "stopped" {
  count                       = var.enable_stopped_ec2 ? 1 : 0
  ami                         = data.aws_ssm_parameter.al2023[0].value
  instance_type               = "t3.nano"
  subnet_id                   = aws_subnet.public[0].id
  associate_public_ip_address = false
  metadata_options { http_tokens = "required" }
  root_block_device {
    volume_size = 8
    volume_type = "gp3"
    encrypted   = true
  }
  tags = { Name = "${var.name_prefix}-stopped-ec2" }
}

resource "aws_ec2_instance_state" "stopped" {
  count       = var.enable_stopped_ec2 ? 1 : 0
  instance_id = aws_instance.stopped[0].id
  state       = "stopped"
}

# --- RDS: tiny instance + manual snapshot ------------------------------------
resource "aws_db_subnet_group" "sbx" {
  count      = var.enable_rds ? 1 : 0
  name       = "${var.name_prefix}-db"
  subnet_ids = aws_subnet.public[*].id
}

resource "random_password" "db" {
  count   = var.enable_rds ? 1 : 0
  length  = 24
  special = false
}

resource "aws_db_instance" "sbx" {
  count                   = var.enable_rds ? 1 : 0
  identifier              = "${var.name_prefix}-db"
  engine                  = "postgres"
  instance_class          = "db.t4g.micro"
  allocated_storage       = 20
  storage_type            = "gp2"
  multi_az                = false
  db_subnet_group_name    = aws_db_subnet_group.sbx[0].name
  username                = "sbxadmin"
  password                = random_password.db[0].result # stays in local state only
  publicly_accessible     = false
  skip_final_snapshot     = true
  deletion_protection     = false
  backup_retention_period = 0
  apply_immediately       = true
  tags                    = merge(local.dev_tags, { Name = "${var.name_prefix}-db" })
}

resource "aws_db_snapshot" "manual" {
  count                  = var.enable_rds ? 1 : 0
  db_instance_identifier = aws_db_instance.sbx[0].identifier
  db_snapshot_identifier = "${var.name_prefix}-db-manual"
  tags                   = local.dev_tags
}

# --- ECS: cluster + desiredCount 0 service on the idle ALB --------------------
resource "aws_ecs_cluster" "sbx" {
  count = var.enable_ecs ? 1 : 0
  name  = "${var.name_prefix}-ecs"
  tags  = local.dev_tags
}

resource "aws_ecs_task_definition" "sbx" {
  count                    = var.enable_ecs ? 1 : 0
  family                   = "${var.name_prefix}-task"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = "256"
  memory                   = "512"
  container_definitions = jsonencode([{
    name         = "web"
    image        = "public.ecr.aws/nginx/nginx:stable"
    essential    = true
    portMappings = [{ containerPort = 80, protocol = "tcp" }]
  }])
}

resource "aws_lb_target_group" "ecs" {
  count       = var.enable_ecs ? 1 : 0
  name        = "${var.name_prefix}-ecs-tg"
  port        = 80
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = aws_vpc.sbx[0].id

  lifecycle {
    precondition {
      condition     = var.enable_idle_alb
      error_message = "enable_ecs needs enable_idle_alb (the service attaches to the sandbox ALB)."
    }
  }
}

resource "aws_lb_listener_rule" "ecs" {
  count        = var.enable_ecs ? 1 : 0
  listener_arn = aws_lb_listener.http[0].arn
  priority     = 10
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.ecs[0].arn
  }
  condition {
    path_pattern { values = ["/ecs*"] }
  }
}

resource "aws_ecs_service" "zero" {
  count           = var.enable_ecs ? 1 : 0
  name            = "${var.name_prefix}-zero"
  cluster         = aws_ecs_cluster.sbx[0].id
  task_definition = aws_ecs_task_definition.sbx[0].arn
  desired_count   = 0
  launch_type     = "FARGATE"
  propagate_tags  = "SERVICE"
  network_configuration {
    subnets          = aws_subnet.public[*].id
    assign_public_ip = false
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.ecs[0].arn
    container_name   = "web"
    container_port   = 80
  }
  tags       = local.dev_tags
  depends_on = [aws_lb_listener_rule.ecs]
}

# --- EKS: control plane only, no nodes ---------------------------------------
resource "aws_iam_role" "eks" {
  count = var.enable_eks ? 1 : 0
  name  = "${var.name_prefix}-eks-cluster"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "eks.amazonaws.com" }, Action = ["sts:AssumeRole", "sts:TagSession"] }]
  })
}

resource "aws_iam_role_policy_attachment" "eks" {
  count      = var.enable_eks ? 1 : 0
  role       = aws_iam_role.eks[0].name
  policy_arn = "arn:aws:iam::aws:policy/AmazonEKSClusterPolicy"
}

resource "aws_eks_cluster" "empty" {
  count    = var.enable_eks ? 1 : 0
  name     = "${var.name_prefix}-eks"
  version  = var.eks_version
  role_arn = aws_iam_role.eks[0].arn
  vpc_config {
    subnet_ids              = aws_subnet.public[*].id
    endpoint_public_access  = false
    endpoint_private_access = true
  }
  upgrade_policy { support_type = "EXTENDED" }
  bootstrap_self_managed_addons = false
  tags                          = local.dev_tags
  depends_on                    = [aws_iam_role_policy_attachment.eks]
}
