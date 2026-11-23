import type { Finding } from "./types";

/**
 * AWS Organizations demo: a management account with three member accounts
 * across us-east-1 and us-west-2 (same list prices for the demo resources). acme-sandbox's member role cannot be
 * assumed, so the demo shows per-account failure isolation.
 *
 * Fixture finding ids are account-local; the org runner suffixes them with
 * the account id exactly like live org scans.
 */
export const ORG_FIXTURE = {
  organizationId: "o-fixture1234",
  managementAccountId: "100000000000",
  managementAccountName: "acme-management",
  memberRoleName: "SightlineReadOnly",
  regions: ["us-east-1", "us-west-2"] as const,
  accounts: [
    { accountId: "210987654321", accountName: "acme-prod" },
    { accountId: "345678901234", accountName: "acme-staging" },
    {
      accountId: "456789012345",
      accountName: "acme-sandbox",
      assumeRoleError:
        "AccessDenied: User: arn:aws:sts::100000000000:assumed-role/SightlineOrgScanner/sightline-scan is not authorized to perform: sts:AssumeRole on resource: arn:aws:iam::456789012345:role/SightlineReadOnly",
    },
  ] as { accountId: string; accountName: string; assumeRoleError?: string }[],
};

const PROD = "210987654321";
const STAGING = "345678901234";

const NO_DELETE = "Sightline does not delete resources.";

export const ORG_FIXTURE_FINDINGS: Finding[] = [
  // acme-prod
  {
    id: "org-fixture-ebs-unattached-prod",
    title: "Unattached EBS volume: vol-0a11ce0001 (500 GiB)",
    severity: "medium",
    pillar: "cost",
    resourceArn: `arn:aws:ec2:us-west-2:${PROD}:volume/vol-0a11ce0001`,
    resourceType: "AWS::EC2::Volume",
    region: "us-west-2",
    accountId: PROD,
    evidence: {
      summary:
        "Volume vol-0a11ce0001 is in state=available (not attached). sizeGiB=500; volumeType=gp3.",
      raw: { VolumeId: "vol-0a11ce0001", State: "available", Size: 500, VolumeType: "gp3" },
    },
    fixGuidance: `Confirm the volume is not needed. If unused, snapshot only if you need the data, then delete the volume. ${NO_DELETE}`,
    status: "open",
    checkId: "ec2.unattached-ebs-volumes",
  },
  {
    id: "org-fixture-nat-idle-prod",
    title: "Idle NAT gateway: nat-0a11ce0002",
    severity: "medium",
    pillar: "cost",
    resourceArn: `arn:aws:ec2:us-west-2:${PROD}:natgateway/nat-0a11ce0002`,
    resourceType: "AWS::EC2::NatGateway",
    region: "us-west-2",
    accountId: PROD,
    evidence:
      "NAT gateway nat-0a11ce0002 had BytesOutToDestination + BytesInFromSource sum=0 over 14 days.",
    fixGuidance: `Confirm no private subnets need this NAT, then delete it if unused. ${NO_DELETE}`,
    status: "open",
    checkId: "ec2.idle-nat-gateways",
  },
  {
    id: "org-fixture-eip-unassoc-prod",
    title: "Unassociated Elastic IP: 192.0.2.44",
    severity: "medium",
    pillar: "cost",
    resourceArn: `arn:aws:ec2:us-east-1:${PROD}:elastic-ip/eipalloc-0a11ce0003`,
    resourceType: "AWS::EC2::EIP",
    region: "us-east-1",
    accountId: PROD,
    evidence:
      "Elastic IP 192.0.2.44 has no AssociationId. Public IPv4 addresses are billed hourly whether in use or idle.",
    fixGuidance: "Associate the address or release it if unused. Sightline does not release addresses.",
    status: "open",
    checkId: "ec2.unassociated-elastic-ips",
  },
  {
    id: "org-fixture-alb-idle-prod",
    title: "Idle Application Load Balancer: prod-api-legacy",
    severity: "medium",
    pillar: "cost",
    resourceArn: `arn:aws:elasticloadbalancing:us-east-1:${PROD}:loadbalancer/app/prod-api-legacy/0a11ce0004abcdef`,
    resourceType: "AWS::ElasticLoadBalancingV2::LoadBalancer",
    region: "us-east-1",
    accountId: PROD,
    evidence:
      "ALB prod-api-legacy has zero registered targets and RequestCount sum=0 over 14 days.",
    fixGuidance: `Confirm the load balancer is not required, then delete it if unused. ${NO_DELETE}`,
    status: "open",
    checkId: "elbv2.idle-application-load-balancers",
  },
  {
    id: "org-fixture-s3-pab-missing-prod",
    title: "S3 bucket has no Public Access Block: acme-prod-exports",
    severity: "high",
    pillar: "security",
    resourceArn: "arn:aws:s3:::acme-prod-exports",
    resourceType: "AWS::S3::Bucket",
    region: "us-west-2",
    accountId: PROD,
    evidence: "GetPublicAccessBlock: configuration not found for this bucket.",
    fixGuidance:
      "Apply a Public Access Block configuration with all four settings enabled on this bucket (or at account level).",
    status: "open",
    checkId: "s3.public-access-block",
  },
  {
    id: "org-fixture-aa-external-prod",
    title: "IAM Access Analyzer: external access to IAM role",
    severity: "high",
    pillar: "security",
    resourceArn: `arn:aws:iam::${PROD}:role/vendor-integration`,
    resourceType: "AWS::IAM::Role",
    region: "us-east-1",
    accountId: PROD,
    evidence:
      "Access Analyzer reported that principal arn:aws:iam::999999999999:root can sts:AssumeRole this role.",
    fixGuidance:
      "Confirm the external account is an expected vendor; otherwise remove it from the role trust policy and require an ExternalId.",
    status: "open",
    checkId: "iam.access-analyzer.active-findings",
  },
  // acme-staging
  {
    id: "org-fixture-ebs-unattached-staging",
    title: "Unattached EBS volume: vol-0b0b0b0001 (120 GiB)",
    severity: "medium",
    pillar: "cost",
    resourceArn: `arn:aws:ec2:us-east-1:${STAGING}:volume/vol-0b0b0b0001`,
    resourceType: "AWS::EC2::Volume",
    region: "us-east-1",
    accountId: STAGING,
    evidence: {
      summary:
        "Volume vol-0b0b0b0001 is in state=available (not attached). sizeGiB=120; volumeType=gp3.",
      raw: { VolumeId: "vol-0b0b0b0001", State: "available", Size: 120, VolumeType: "gp3" },
    },
    fixGuidance: `Confirm the volume is not needed. If unused, snapshot only if you need the data, then delete the volume. ${NO_DELETE}`,
    status: "open",
    checkId: "ec2.unattached-ebs-volumes",
  },
  {
    id: "org-fixture-eip-unassoc-staging",
    title: "Unassociated Elastic IP: 198.51.100.77",
    severity: "medium",
    pillar: "cost",
    resourceArn: `arn:aws:ec2:us-west-2:${STAGING}:elastic-ip/eipalloc-0b0b0b0002`,
    resourceType: "AWS::EC2::EIP",
    region: "us-west-2",
    accountId: STAGING,
    evidence:
      "Elastic IP 198.51.100.77 has no AssociationId. Public IPv4 addresses are billed hourly whether in use or idle.",
    fixGuidance: "Associate the address or release it if unused. Sightline does not release addresses.",
    status: "open",
    checkId: "ec2.unassociated-elastic-ips",
  },
  {
    id: "org-fixture-nat-idle-staging",
    title: "Idle NAT gateway: nat-0b0b0b0003",
    severity: "medium",
    pillar: "cost",
    resourceArn: `arn:aws:ec2:us-east-1:${STAGING}:natgateway/nat-0b0b0b0003`,
    resourceType: "AWS::EC2::NatGateway",
    region: "us-east-1",
    accountId: STAGING,
    evidence:
      "NAT gateway nat-0b0b0b0003 had BytesOutToDestination + BytesInFromSource sum=0 over 14 days.",
    fixGuidance: `Confirm no private subnets need this NAT, then delete it if unused. ${NO_DELETE}`,
    status: "open",
    checkId: "ec2.idle-nat-gateways",
  },
  {
    id: "org-fixture-old-snap-staging",
    title: "EBS snapshot older than 90 days: snap-0b0b0b0004",
    severity: "low",
    pillar: "cost",
    resourceArn: `arn:aws:ec2:us-east-1:${STAGING}:snapshot/snap-0b0b0b0004`,
    resourceType: "AWS::EC2::Snapshot",
    region: "us-east-1",
    accountId: STAGING,
    evidence:
      "Snapshot snap-0b0b0b0004 (50 GiB) is older than 90 days. Age alone does not prove it is unused.",
    fixGuidance: `Review retention policy and AMI dependencies before deleting. ${NO_DELETE}`,
    status: "open",
    checkId: "ec2.old-ebs-snapshots",
  },
  {
    id: "org-fixture-iam-root-mfa-staging",
    title: "Root user MFA is not enabled",
    severity: "critical",
    pillar: "security",
    resourceArn: `arn:aws:iam::${STAGING}:root`,
    resourceType: "AWS::IAM::RootUser",
    region: "global",
    accountId: STAGING,
    evidence: {
      summary: "GetAccountSummary AccountMFAEnabled=0 (root MFA off).",
      raw: { AccountMFAEnabled: 0 },
    },
    fixGuidance:
      "Enable MFA on the root user, or use centralised root access management for member accounts in AWS Organizations.",
    status: "open",
    checkId: "iam.root-mfa",
  },
];

/** Fixture findings for one member account limited to the scanned regions (global kept). */
export function orgFixtureFindingsFor(
  accountId: string,
  regions: string[],
  globalCheckIds: Set<string>
): Finding[] {
  const wanted = new Set(regions);
  return ORG_FIXTURE_FINDINGS.filter(
    (f) =>
      f.accountId === accountId &&
      (globalCheckIds.has(f.checkId) || f.region === "global" || wanted.has(f.region))
  );
}
