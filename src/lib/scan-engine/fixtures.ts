import type { Finding } from "./types";

/**
 * Fixture findings used when AWS credentials are unavailable.
 * Keeps the UI and API usable for local demos.
 *
 * Multi-region demo data: regional findings span eu-west-1, us-east-1 and
 * eu-central-1 (see FIXTURE_REGIONS in ./regions). IAM findings are labelled
 * region "global"; S3 findings carry the bucket's region.
 */
export const FIXTURE_FINDINGS: Finding[] = [
  {
    id: "fixture-aa-external-access-1",
    title: "IAM Access Analyzer: external access to S3 bucket",
    severity: "high",
    pillar: "security",
    resourceArn: "arn:aws:s3:::example-public-assets",
    resourceType: "AWS::S3::Bucket",
    region: "us-east-1",
    accountId: "123456789012",
    evidence: {
      summary:
        "Access Analyzer reported that principal arn:aws:iam::999999999999:root can GetObject on this bucket.",
      raw: {
        findingType: "ExternalAccess",
        status: "ACTIVE",
      },
    },
    fixGuidance:
      "Review the bucket policy and remove unintended cross-account or public principals. Prefer least-privilege grants and block public access if public read is not required.",
    status: "open",
    checkId: "iam.access-analyzer.active-findings",
  },
  {
    id: "fixture-aa-unused-permission-1",
    title: "IAM Access Analyzer: unused IAM permission",
    severity: "medium",
    pillar: "security",
    resourceArn: "arn:aws:iam::123456789012:role/legacy-batch-role",
    resourceType: "AWS::IAM::Role",
    region: "us-east-1",
    accountId: "123456789012",
    evidence:
      "Analyzer flagged broad s3:* on a role with no recent use of those actions.",
    fixGuidance:
      "Trim the role policy to actions actually used. Generate a least-privilege policy from Access Analyzer unused-access findings where available.",
    status: "open",
    checkId: "iam.access-analyzer.active-findings",
  },
  {
    id: "fixture-s3-pab-incomplete-1",
    title: "S3 bucket Public Access Block incomplete: demo-open-logs",
    severity: "high",
    pillar: "security",
    resourceArn: "arn:aws:s3:::demo-open-logs",
    resourceType: "AWS::S3::Bucket",
    region: "us-east-1",
    accountId: "123456789012",
    evidence: {
      summary:
        "BlockPublicAcls=true; IgnorePublicAcls=true; BlockPublicPolicy=false; RestrictPublicBuckets=false",
      raw: {
        BlockPublicAcls: true,
        IgnorePublicAcls: true,
        BlockPublicPolicy: false,
        RestrictPublicBuckets: false,
      },
    },
    fixGuidance:
      "Enable all four S3 Public Access Block settings on this bucket (BlockPublicAcls, IgnorePublicAcls, BlockPublicPolicy, RestrictPublicBuckets), or set them at the account level.",
    status: "open",
    checkId: "s3.public-access-block",
  },
  {
    id: "fixture-s3-pab-missing-1",
    title: "S3 bucket has no Public Access Block: demo-legacy-assets",
    severity: "high",
    pillar: "security",
    resourceArn: "arn:aws:s3:::demo-legacy-assets",
    resourceType: "AWS::S3::Bucket",
    region: "eu-west-1",
    accountId: "123456789012",
    evidence: "GetPublicAccessBlock: configuration not found for this bucket.",
    fixGuidance:
      "Apply a Public Access Block configuration with all four settings enabled on this bucket (or at account level).",
    status: "open",
    checkId: "s3.public-access-block",
  },

  {
    id: "fixture-iam-root-mfa-1",
    title: "Root user MFA is not enabled",
    severity: "critical",
    pillar: "security",
    resourceArn: "arn:aws:iam::123456789012:root",
    resourceType: "AWS::IAM::RootUser",
    region: "global",
    accountId: "123456789012",
    evidence: {
      summary: "GetAccountSummary AccountMFAEnabled=0 (root MFA off).",
      raw: { AccountMFAEnabled: 0 },
    },
    fixGuidance:
      "Sign in as the root user and enable MFA (virtual or hardware). Prefer day-to-day work with IAM roles; keep root locked with MFA.",
    status: "open",
    checkId: "iam.root-mfa",
  },
  {
    id: "fixture-iam-unused-key-1",
    title: "IAM access key unused 120+ days: legacy-ci (AKIA…EXAMPLE)",
    severity: "medium",
    pillar: "security",
    resourceArn: "arn:aws:iam::123456789012:user/legacy-ci",
    resourceType: "AWS::IAM::AccessKey",
    region: "global",
    accountId: "123456789012",
    evidence: {
      summary:
        "Access key AKIA…EXAMPLE last used 2025-05-01T00:00:00.000Z (service=s3); ageDays=120.",
      raw: {
        userName: "legacy-ci",
        unusedKeyDaysThreshold: 90,
      },
    },
    fixGuidance:
      "Deactivate and delete unused IAM user access keys. Prefer IAM roles and short-lived credentials over long-lived access keys.",
    status: "open",
    checkId: "iam.root-mfa",
  },
  {
    id: "fixture-cost-info-1",
    title: "No live AWS session — showing fixture findings",
    severity: "info",
    pillar: "cost",
    region: "global",
    accountId: "123456789012",
    evidence:
      "AWS credentials were not detected. Sightline fell back to multi-region fixture data (eu-west-1, us-east-1, eu-central-1) so the UI remains usable.",
    fixGuidance:
      "Export AWS_REGION and standard AWS credentials (env vars, shared credentials file, or IAM role) with the read-only permissions in docs/saas-customer-permissions.json, then re-run the scan.",
    status: "open",
    checkId: "sightline.fixture-notice",
  },
  {
    id: "fixture-ebs-unattached-1",
    title: "Unattached EBS volume: vol-0fixture111 (100 GiB)",
    severity: "medium",
    pillar: "cost",
    resourceArn: "arn:aws:ec2:us-east-1:123456789012:volume/vol-0fixture111",
    resourceType: "AWS::EC2::Volume",
    region: "us-east-1",
    accountId: "123456789012",
    evidence: {
      summary:
        "Volume vol-0fixture111 is in state=available (not attached). sizeGiB=100; volumeType=gp3.",
      raw: { VolumeId: "vol-0fixture111", State: "available", Size: 100, VolumeType: "gp3" },
    },
    fixGuidance:
      "Confirm the volume is not needed. If unused, snapshot only if you need the data, then delete the volume. Sightline does not delete resources.",
    status: "open",
    checkId: "ec2.unattached-ebs-volumes",
  },
  {
    id: "fixture-ebs-old-snap-1",
    title: "EBS snapshot older than 90 days: snap-0fixture222",
    severity: "low",
    pillar: "cost",
    resourceArn: "arn:aws:ec2:us-east-1:123456789012:snapshot/snap-0fixture222",
    resourceType: "AWS::EC2::Snapshot",
    region: "us-east-1",
    accountId: "123456789012",
    evidence:
      "Snapshot snap-0fixture222 is older than 90 days. Age alone does not prove it is unused.",
    fixGuidance:
      "Review retention policy and AMI dependencies before deleting. Sightline does not delete resources.",
    status: "open",
    checkId: "ec2.old-ebs-snapshots",
  },
  {
    id: "fixture-eip-unassoc-1",
    title: "Unassociated Elastic IP: 203.0.113.10",
    severity: "medium",
    pillar: "cost",
    resourceArn: "arn:aws:ec2:us-east-1:123456789012:elastic-ip/eipalloc-0fixture333",
    resourceType: "AWS::EC2::EIP",
    region: "us-east-1",
    accountId: "123456789012",
    evidence:
      "Elastic IP 203.0.113.10 has no AssociationId. Public IPv4 addresses are billed hourly whether in use or idle.",
    fixGuidance:
      "Associate the address or release it if unused. Sightline does not release addresses.",
    status: "open",
    checkId: "ec2.unassociated-elastic-ips",
  },
  {
    id: "fixture-nat-idle-1",
    title: "Idle NAT gateway: nat-0fixture444",
    severity: "medium",
    pillar: "cost",
    resourceArn: "arn:aws:ec2:us-east-1:123456789012:natgateway/nat-0fixture444",
    resourceType: "AWS::EC2::NatGateway",
    region: "us-east-1",
    accountId: "123456789012",
    evidence:
      "NAT gateway nat-0fixture444 had BytesOutToDestination + BytesInFromSource sum=0 over 14 days.",
    fixGuidance:
      "Confirm no private subnets need this NAT, then delete it if unused. Sightline does not delete resources.",
    status: "open",
    checkId: "ec2.idle-nat-gateways",
  },
  {
    id: "fixture-alb-idle-1",
    title: "Idle Application Load Balancer: fixture-alb",
    severity: "medium",
    pillar: "cost",
    resourceArn:
      "arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/app/fixture-alb/50dc6c495c0c9188",
    resourceType: "AWS::ElasticLoadBalancingV2::LoadBalancer",
    region: "us-east-1",
    accountId: "123456789012",
    evidence:
      "ALB fixture-alb has zero registered targets and RequestCount sum=0 over 14 days.",
    fixGuidance:
      "Confirm the load balancer is not required, then delete it if unused. Sightline does not delete resources.",
    status: "open",
    checkId: "elbv2.idle-application-load-balancers",
  },
  // ── eu-west-1 (Ireland) ────────────────────────────────────────────────
  {
    id: "fixture-aa-no-analyzer-eu-west-1",
    title: "No IAM Access Analyzer configured in this region",
    severity: "medium",
    pillar: "security",
    region: "eu-west-1",
    accountId: "123456789012",
    evidence:
      "ListAnalyzers returned zero analyzers in eu-west-1. Without an analyzer, external-access findings are not being monitored in this region.",
    fixGuidance:
      "Create an account-level Access Analyzer (external access) in this region, or enable unused-access analyzer where available.",
    status: "open",
    checkId: "iam.access-analyzer.active-findings",
  },
  {
    id: "fixture-ebs-unattached-euw1",
    title: "Unattached EBS volume: vol-0fixture555 (250 GiB)",
    severity: "medium",
    pillar: "cost",
    resourceArn: "arn:aws:ec2:eu-west-1:123456789012:volume/vol-0fixture555",
    resourceType: "AWS::EC2::Volume",
    region: "eu-west-1",
    accountId: "123456789012",
    evidence: {
      summary:
        "Volume vol-0fixture555 is in state=available (not attached). sizeGiB=250; volumeType=gp3.",
      raw: { VolumeId: "vol-0fixture555", State: "available", Size: 250, VolumeType: "gp3" },
    },
    fixGuidance:
      "Confirm the volume is not needed. If unused, snapshot only if you need the data, then delete the volume. Sightline does not delete resources.",
    status: "open",
    checkId: "ec2.unattached-ebs-volumes",
  },
  {
    id: "fixture-nat-idle-euw1",
    title: "Idle NAT gateway: nat-0fixture666",
    severity: "medium",
    pillar: "cost",
    resourceArn: "arn:aws:ec2:eu-west-1:123456789012:natgateway/nat-0fixture666",
    resourceType: "AWS::EC2::NatGateway",
    region: "eu-west-1",
    accountId: "123456789012",
    evidence:
      "NAT gateway nat-0fixture666 had BytesOutToDestination + BytesInFromSource sum=0 over 14 days.",
    fixGuidance:
      "Confirm no private subnets need this NAT, then delete it if unused. Sightline does not delete resources.",
    status: "open",
    checkId: "ec2.idle-nat-gateways",
  },
  // ── eu-central-1 (Frankfurt) ───────────────────────────────────────────
  {
    id: "fixture-eip-unassoc-euc1",
    title: "Unassociated Elastic IP: 198.51.100.24",
    severity: "medium",
    pillar: "cost",
    resourceArn: "arn:aws:ec2:eu-central-1:123456789012:elastic-ip/eipalloc-0fixture777",
    resourceType: "AWS::EC2::EIP",
    region: "eu-central-1",
    accountId: "123456789012",
    evidence:
      "Elastic IP 198.51.100.24 has no AssociationId. Public IPv4 addresses are billed hourly whether in use or idle.",
    fixGuidance:
      "Associate the address or release it if unused. Sightline does not release addresses.",
    status: "open",
    checkId: "ec2.unassociated-elastic-ips",
  },
  {
    id: "fixture-alb-idle-euc1",
    title: "Idle Application Load Balancer: fixture-alb-fra",
    severity: "medium",
    pillar: "cost",
    resourceArn:
      "arn:aws:elasticloadbalancing:eu-central-1:123456789012:loadbalancer/app/fixture-alb-fra/7f3e9a1b2c4d5e6f",
    resourceType: "AWS::ElasticLoadBalancingV2::LoadBalancer",
    region: "eu-central-1",
    accountId: "123456789012",
    evidence:
      "ALB fixture-alb-fra has registered targets but RequestCount sum=0 over 14 days.",
    fixGuidance:
      "Confirm the load balancer is not required, then delete it if unused. Sightline does not delete resources.",
    status: "open",
    checkId: "elbv2.idle-application-load-balancers",
  },
  {
    id: "fixture-ebs-unattached-euc1",
    title: "Unattached EBS volume: vol-0fixture999 (40 GiB)",
    severity: "medium",
    pillar: "cost",
    resourceArn: "arn:aws:ec2:eu-central-1:123456789012:volume/vol-0fixture999",
    resourceType: "AWS::EC2::Volume",
    region: "eu-central-1",
    accountId: "123456789012",
    evidence: {
      summary:
        "Volume vol-0fixture999 is in state=available (not attached). sizeGiB=40; volumeType=gp3.",
      raw: { VolumeId: "vol-0fixture999", State: "available", Size: 40, VolumeType: "gp3" },
    },
    fixGuidance:
      "Confirm the volume is not needed. If unused, snapshot only if you need the data, then delete the volume. Sightline does not delete resources.",
    status: "open",
    checkId: "ec2.unattached-ebs-volumes",
  },
];
