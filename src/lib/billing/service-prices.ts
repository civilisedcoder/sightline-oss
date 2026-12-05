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
 *
 * Bundled baseline: servicePrices() reads through the price layer, so values
 * from the weekly AWS Price List sync win where they exist.
 */
import { priceOf } from "@/lib/pricing/active";
import { K } from "@/lib/pricing/keys";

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

const SCALAR_FIELDS = ["eksClusterPerHour", "eksExtendedSupportExtraPerHour", "albPerHour", "rdsSnapshotPerGBMonth", "logsStoragePerGBMonth"] as const;

/** Service prices for a region (synced, else bundled); undefined unless every field is priced. */
export function servicePrices(region: string): RegionServicePrices | undefined {
  const p = (f: string) => priceOf(K.svc(region, f));
  const out: Record<string, unknown> = {};
  for (const f of SCALAR_FIELDS) {
    const v = p(f);
    if (v === undefined) return undefined;
    out[f] = v;
  }
  for (const f of ["rdsStoragePerGBMonth", "rdsMultiAzStoragePerGBMonth"] as const) {
    const gp2 = p(`${f}.gp2`);
    const gp3 = p(`${f}.gp3`);
    if (gp2 === undefined || gp3 === undefined) return undefined;
    out[f] = { gp2, gp3 };
  }
  return out as unknown as RegionServicePrices;
}

export function monthly(perHour: number): number {
  return Math.round(perHour * HOURS_PER_MONTH * 100) / 100;
}
