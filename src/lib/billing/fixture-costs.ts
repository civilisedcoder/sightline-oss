/**
 * Fixture / fallback monthly cost estimates when Cost Explorer is unavailable.
 *
 * Amounts are AWS On-Demand list prices in USD for us-east-1 (US East, N. Virginia),
 * which are identical for us-west-2 (Oregon), the other demo region. Hourly prices
 * are converted at AWS's 730 hours per month. Checked 11 Oct 2026 against the AWS
 * Price List data behind the public pricing pages:
 *
 * - EBS gp3 storage $0.08 per GB-month; EBS snapshots (standard) $0.05 per GB-month
 *   https://aws.amazon.com/ebs/pricing/
 *   (b0.p.awsstatic.com/pricing/2.0/meteredUnitMaps/ec2/USD/current/ebs.json)
 * - Public IPv4 address, idle or in use, $0.005 per hour -> $3.65 per month
 *   https://aws.amazon.com/vpc/pricing/  (…/meteredUnitMaps/vpc/USD/current/vpc.json)
 * - NAT gateway $0.045 per hour -> $32.85 per month, plus $0.045 per GB processed
 *   (an idle gateway processes ~0 GB) https://aws.amazon.com/vpc/pricing/
 *   (…/meteredUnitMaps/ec2/USD/current/natgateway.json)
 * - Application Load Balancer $0.0225 per hour -> $16.43 per month, plus $0.008 per
 *   LCU-hour for LCUs actually used. ALBs have no minimum LCU charge, so an idle ALB
 *   with no traffic adds ~$0. https://aws.amazon.com/elasticloadbalancing/pricing/
 *   (pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSELB/current/us-east-1/index.json)
 *
 * The currency label is applied by the caller (SIGHTLINE_CURRENCY, USD default).
 * Other regions' list prices differ; these are demo / fallback figures only.
 */
export const HOURS_PER_MONTH = 730;
export const AWS_LIST_PRICES_USD_US_EAST_1 = {
  ebsGp3PerGBMonth: 0.08,
  ebsSnapshotPerGBMonth: 0.05,
  publicIpv4PerHour: 0.005,
  natGatewayPerHour: 0.045,
  albPerHour: 0.0225,
} as const;

export type FixtureCostKey =
  | "ebs-gp3-gib"
  | "ebs-snapshot-gib"
  | "elastic-ip"
  | "nat-gateway"
  | "application-load-balancer";

/** Approximate monthly unit costs used when CE has no RESOURCE_ID row. */
export const FIXTURE_UNIT_COSTS: Record<FixtureCostKey, number> = {
  "ebs-gp3-gib": 0.08,
  "ebs-snapshot-gib": 0.05,
  "elastic-ip": 3.65, // 0.005 × 730
  "nat-gateway": 32.85, // 0.045 × 730
  "application-load-balancer": 16.43, // 0.0225 × 730 = 16.425
};

/** Demo resource → monthly cost map (matches fixture finding resource IDs). */
export const FIXTURE_RESOURCE_MONTHLY: Record<string, number> = {
  "vol-0fixture111": 8.0, // 100 GiB × 0.08
  "snap-0fixture222": 2.5,
  "eipalloc-0fixture333": 3.65,
  "nat-0fixture444": 32.85,
  "fixture-alb": 16.43,
  "app/fixture-alb/50dc6c495c0c9188": 16.43,
  // Multi-region demo (eu-west-1 / eu-central-1)
  "vol-0fixture555": 20.0, // 250 GiB × 0.08 (eu-west-1)
  "nat-0fixture666": 32.85, // eu-west-1 (us-east-1 rate; illustrative)
  "eipalloc-0fixture777": 3.65, // eu-central-1
  "fixture-alb-fra": 16.43, // eu-central-1 (us-east-1 rate; illustrative)
  "app/fixture-alb-fra/7f3e9a1b2c4d5e6f": 16.43,
  "vol-0fixture999": 3.2, // 40 GiB × 0.08 (eu-central-1)
  // Organization demo (see ORG_FIXTURE in scan-engine/org-fixtures.ts)
  "vol-0a11ce0001": 40.0, // acme-prod us-west-2, 500 GiB × 0.08
  "nat-0a11ce0002": 32.85, // acme-prod us-west-2
  "eipalloc-0a11ce0003": 3.65, // acme-prod us-east-1
  "vol-0b0b0b0001": 9.6, // acme-staging us-east-1, 120 GiB × 0.08
  "eipalloc-0b0b0b0002": 3.65, // acme-staging us-west-2
  "nat-0b0b0b0003": 32.85, // acme-staging us-east-1
  "snap-0b0b0b0004": 2.5, // acme-staging us-east-1, 50 GiB × 0.05
};

/** Demo account monthly spend (all regions) shown when CE is unavailable. */
export const FIXTURE_MONTHLY_SPEND = 1842.5;

/**
 * Demo org month-to-date spend per linked account, as a payer-level Cost
 * Explorer query grouped by LINKED_ACCOUNT would return it. The sandbox
 * account's spend is visible to the payer even though its AssumeRole fails.
 */
export const FIXTURE_ORG_SPEND_BY_ACCOUNT: Record<string, number> = {
  "210987654321": 1240.3, // acme-prod
  "345678901234": 412.75, // acme-staging
  "456789012345": 96.1, // acme-sandbox (AssumeRole denied in the demo)
};
