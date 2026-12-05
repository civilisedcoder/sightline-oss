/**
 * Flat SKU keys for AWS list prices (USD). One key per price the checks and
 * the plan-cost estimator use. Units are in the key name's comment.
 */
export const K = {
  /** EC2 On-Demand Linux, shared tenancy, no pre-installed software: $/hour. */
  ec2: (region: string, type: string) => `aws:ec2:${region}:${type}`,
  /** EBS storage: $/GB-month. */
  ebs: (region: string, volumeType: string) => `aws:ebs:${region}:${volumeType}`,
  /** gp3 IOPS above the included baseline: $/IOPS-month. */
  gp3Iops: (region: string) => `aws:ebs-gp3-iops:${region}`,
  /** gp3 throughput above the included baseline: $/MiBps-month. */
  gp3MiBps: (region: string) => `aws:ebs-gp3-mibps:${region}`,
  /** io1 / io2 provisioned IOPS tier ending at `upTo` IOPS ("inf" for the last tier): $/IOPS-month. */
  ebsPiops: (region: string, vol: "io1" | "io2", upTo: number | "inf") => `aws:ebs-piops:${region}:${vol}:${upTo}`,
  natHour: (region: string) => `aws:nat-hour:${region}`,
  natGb: (region: string) => `aws:nat-gb:${region}`,
  /** Scalar service prices (RegionServicePrices field names, flattened with "."). */
  svc: (region: string, field: string) => `aws:svc:${region}:${field}`,
  /** RDS storage extras: deployment single|multi, field from RdsStorageExtras. */
  rdsExtra: (region: string, dep: "single" | "multi", field: string) => `aws:rds-extra:${region}:${dep}:${field}`,
  /** RDS On-Demand instance-hour: $/hour. */
  rdsInstance: (region: string, engine: string, dep: "single" | "multi", cls: string) => `aws:rds:${region}:${engine}:${dep}:${cls}`,
};

/** Region part of a key (third ":" segment). */
export function keyRegion(key: string): string | undefined {
  return key.split(":")[2];
}

/** Source that owns a key. */
export function keySource(key: string): "aws-ec2" | "aws-rds" | "aws-eks" | "aws-elb" | "aws-cloudwatch" | undefined {
  const kind = key.split(":")[1];
  if (kind === "ec2" || kind === "ebs" || kind === "ebs-gp3-iops" || kind === "ebs-gp3-mibps" || kind === "ebs-piops" || kind === "nat-hour" || kind === "nat-gb") return "aws-ec2";
  if (kind === "rds" || kind === "rds-extra") return "aws-rds";
  if (kind === "svc") {
    const f = key.split(":")[3] ?? "";
    if (f.startsWith("eks")) return "aws-eks";
    if (f === "albPerHour") return "aws-elb";
    if (f === "logsStoragePerGBMonth") return "aws-cloudwatch";
    if (f.startsWith("rds")) return "aws-rds";
  }
  return undefined;
}
