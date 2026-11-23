/**
 * Verified AWS On-Demand list prices (USD) for the RDS / ECS / EKS checks,
 * per region. Only regions listed here have prices; anywhere else the checks
 * report the saving as unknown rather than guessing.
 *
 * Source: AWS Price List API (pricing:GetProducts, us-east-1 endpoint),
 * checked 14 Oct 2026. Usage types quoted for each value.
 *   EKS cluster              AmazonEKS-Hours:perCluster        $0.10/h (both regions)
 *   EKS extended support     AmazonEKS-Hours:extendedSupport   +$0.50/h on top (both regions)
 *   ALB hour                 LoadBalancerUsage                 us-east-1 $0.0225, eu-west-2 $0.02646
 *   RDS gp2 storage          RDS:GP2-Storage (Single-AZ)       us-east-1 $0.115, eu-west-2 $0.133 per GB-month
 *   RDS gp3 storage          RDS:GP3-Storage (Single-AZ)       same as gp2 in both regions
 *   RDS Multi-AZ gp2/gp3     RDS:Multi-AZ-GP2/GP3-Storage      us-east-1 $0.23,  eu-west-2 $0.266 per GB-month
 *   RDS snapshot / backup    RDS:ChargedBackupUsage            us-east-1 $0.095, eu-west-2 $0.10 per GB-month
 *   CloudWatch Logs storage  <region>-TimedStorage-ByteHrs     us-east-1 $0.03, eu-west-2 $0.0315 per GB-month (checked 29 Oct 2026)
 * Instance-hour prices (RDS classes, EC2 node types, Fargate) are NOT tabled,
 * so savings that depend on them are reported as unknown.
 */
export const HOURS_PER_MONTH = 730;

export interface RegionServicePrices {
  eksClusterPerHour: number;
  eksExtendedSupportExtraPerHour: number;
  albPerHour: number;
  rdsStoragePerGBMonth: { gp2: number; gp3: number };
  rdsMultiAzStoragePerGBMonth: { gp2: number; gp3: number };
  rdsSnapshotPerGBMonth: number;
  /** CloudWatch Logs stored (archived) data, per GB-month. */
  logsStoragePerGBMonth: number;
}

export const VERIFIED_SERVICE_PRICES_USD: Record<string, RegionServicePrices> = {
  "us-east-1": {
    eksClusterPerHour: 0.1,
    eksExtendedSupportExtraPerHour: 0.5,
    albPerHour: 0.0225,
    rdsStoragePerGBMonth: { gp2: 0.115, gp3: 0.115 },
    rdsMultiAzStoragePerGBMonth: { gp2: 0.23, gp3: 0.23 },
    rdsSnapshotPerGBMonth: 0.095,
    logsStoragePerGBMonth: 0.03,
  },
  "eu-west-2": {
    eksClusterPerHour: 0.1,
    eksExtendedSupportExtraPerHour: 0.5,
    albPerHour: 0.02646,
    rdsStoragePerGBMonth: { gp2: 0.133, gp3: 0.133 },
    rdsMultiAzStoragePerGBMonth: { gp2: 0.266, gp3: 0.266 },
    rdsSnapshotPerGBMonth: 0.1,
    logsStoragePerGBMonth: 0.0315,
  },
};

export function servicePrices(region: string): RegionServicePrices | undefined {
  return VERIFIED_SERVICE_PRICES_USD[region];
}

export function monthly(perHour: number): number {
  return Math.round(perHour * HOURS_PER_MONTH * 100) / 100;
}
