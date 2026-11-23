/**
 * Per-resource-type pricers. Each reads one side of a plan change and returns
 * a monthly USD list price built only from Sightline's verified tables
 * (src/lib/billing), or says plainly why it can't. No guessing: an unknown
 * value, region, class or engine is "not priced", never estimated.
 */
import { ebsGbMonthPrice, ec2HourlyPrice, GP3_INCLUDED, GP3_PERFORMANCE_USD } from "@/lib/billing/ec2-prices";
import { EBS_PIOPS_USD, NAT_GATEWAY_USD, RDS_PRICED_ENGINES, RDS_STORAGE_EXTRAS_USD, rdsGp3Baseline, rdsHourlyPrice, tieredIopsMonthly } from "@/lib/billing/plan-cost-prices";
import { HOURS_PER_MONTH, servicePrices } from "@/lib/billing/service-prices";
import type { StateView } from "./state";
import type { CostComponent, PriceConfidence, PriceOutcome } from "./types";

export type Pricer = (s: StateView, region: string | undefined) => PriceOutcome;

const round4 = (n: number) => Math.round(n * 10000) / 10000;
const hoursLabel = `${HOURS_PER_MONTH} h`;

function priced(components: CostComponent[], confidence: PriceConfidence, caveats: string[]): PriceOutcome {
  const monthlyUsd = round4(components.reduce((a, c) => a + c.monthlyUsd, 0));
  return { kind: "priced", monthlyUsd, components: components.map((c) => ({ ...c, monthlyUsd: round4(c.monthlyUsd) })), confidence, caveats };
}

function noRegion(): PriceOutcome {
  return { kind: "unpriced", reason: "region not known from the plan (set `aws-region`, or a constant provider region)" };
}

function why(s: StateView, attr: string, what: string): string {
  const r = s.get(attr);
  if (r.status === "unknown") return `${what} is not known until apply`;
  if (r.status === "sensitive") return `${what} is marked sensitive`;
  return `${what} is not set`;
}

// ---------------------------------------------------------------- EBS volumes

interface EbsSpec {
  type: string;
  sizeGb: number;
  iops?: number;
  throughput?: number;
}

/** Monthly EBS components for one volume, or a reason it can't be priced. */
export function ebsComponents(region: string, v: EbsSpec, label: string): CostComponent[] | string {
  const gb = ebsGbMonthPrice(region, v.type);
  if (gb === undefined) return `no verified EBS ${v.type} price in ${region}`;
  const out: CostComponent[] = [{ label: `${label}: ${v.type} storage ${v.sizeGb} GB`, monthlyUsd: v.sizeGb * gb }];
  if (v.type === "gp3") {
    const perf = GP3_PERFORMANCE_USD[region];
    const extraIops = Math.max(0, (v.iops ?? GP3_INCLUDED.iops) - GP3_INCLUDED.iops);
    const extraTp = Math.max(0, (v.throughput ?? GP3_INCLUDED.throughputMiBps) - GP3_INCLUDED.throughputMiBps);
    if ((extraIops || extraTp) && !perf) return `no verified gp3 performance price in ${region}`;
    if (perf && extraIops) out.push({ label: `${label}: gp3 IOPS above 3,000 (${extraIops.toLocaleString("en-GB")} extra)`, monthlyUsd: extraIops * perf.perIopsMonth });
    if (perf && extraTp) out.push({ label: `${label}: gp3 throughput above 125 MiB/s (${extraTp} MiB/s extra)`, monthlyUsd: extraTp * perf.perMiBpsMonth });
  } else if (v.type === "io1" || v.type === "io2") {
    const tiers = EBS_PIOPS_USD[region]?.[v.type];
    if (!tiers) return `no verified ${v.type} IOPS price in ${region}`;
    if (v.iops === undefined) return `${v.type} IOPS is not known`;
    out.push({ label: `${label}: ${v.type} provisioned IOPS (${v.iops})`, monthlyUsd: tieredIopsMonthly(v.iops, tiers) });
  }
  return out;
}

export const priceEbsVolume: Pricer = (s, region) => {
  if (!region) return noRegion();
  const sizeGb = s.num("size");
  if (sizeGb === undefined) {
    const unknown = s.get("size").status === "unknown" || s.get("size").status === "absent";
    return { kind: "unpriced", reason: why(s, "size", "volume size") + (unknown ? " (for example it comes from a snapshot)" : "") };
  }
  const caveats: string[] = [];
  let confidence: PriceConfidence = "high";
  let type = s.str("type");
  if (!type) {
    const r = s.get("type");
    if (r.status === "sensitive") return { kind: "unpriced", reason: "volume type is marked sensitive" };
    type = "gp2";
    confidence = "medium";
    caveats.push("`type` not set: assumed gp2, the EC2 API default");
  }
  const parts = ebsComponents(region, { type, sizeGb, iops: s.num("iops"), throughput: s.num("throughput") }, "volume");
  if (typeof parts === "string") return { kind: "unpriced", reason: parts };
  return priced(parts, confidence, caveats);
};

// ---------------------------------------------------------------- EC2 instances

const BURSTABLE = /^(t1|t2|t3|t3a|t4g)\./;

export const priceEc2Instance: Pricer = (s, region) => {
  if (!region) return noRegion();
  const type = s.str("instance_type");
  if (!type) return { kind: "unpriced", reason: why(s, "instance_type", "instance type") };
  const tenancy = s.str("tenancy");
  if (tenancy && tenancy !== "default") return { kind: "unpriced", reason: `${tenancy} tenancy is not priced` };
  const market = s.str("instance_market_options", 0, "market_type");
  if (market === "spot") return { kind: "unpriced", reason: "Spot instances are not priced (variable market price)" };
  const hourly = ec2HourlyPrice(region, type);
  if (hourly === undefined) return { kind: "unpriced", reason: `no verified On-Demand price for ${type} in ${region}` };

  const components: CostComponent[] = [{ label: `instance ${type} (Linux, On-Demand, ${hoursLabel})`, monthlyUsd: hourly * HOURS_PER_MONTH }];
  const caveats = ["Assumes a Linux AMI with no licence charge (the AMI is not inspected)"];
  if (BURSTABLE.test(type)) caveats.push("Burstable type: CPU-credit surplus charges (unlimited mode) are not included");

  const volume = (path: (string | number)[], label: string, typeFallback?: string) => {
    const size = s.num(...path, "volume_size");
    const vtype = s.str(...path, "volume_type") ?? typeFallback;
    if (size === undefined || !vtype) {
      caveats.push(`${label} not priced: its size/type come from the AMI or are not known until apply`);
      return;
    }
    const parts = ebsComponents(region, { type: vtype, sizeGb: size, iops: s.num(...path, "iops"), throughput: s.num(...path, "throughput") }, label);
    if (typeof parts === "string") caveats.push(`${label} not priced: ${parts}`);
    else components.push(...parts);
  };
  const roots = s.listLength("root_block_device");
  if (roots === undefined || roots === 0) caveats.push("root volume not priced: its size/type come from the AMI");
  else volume(["root_block_device", 0], "root volume");
  const extra = s.listLength("ebs_block_device");
  // A wholly unknown ebs_block_device list means none are configured (any come from the AMI, covered by the AMI caveat).
  for (let i = 0; i < (extra ?? 0); i++) volume(["ebs_block_device", i], `ebs_block_device[${i}]`);
  return priced(components, "medium", caveats);
};

// ---------------------------------------------------------------- RDS instances

const RDS_BURSTABLE = /^db\.t\d/;

export const priceDbInstance: Pricer = (s, region) => {
  if (!region) return noRegion();
  const engine = s.str("engine");
  if (!engine) return { kind: "unpriced", reason: why(s, "engine", "engine") };
  if (!(RDS_PRICED_ENGINES as readonly string[]).includes(engine)) return { kind: "unpriced", reason: `engine ${engine} is not priced (only MySQL, PostgreSQL and MariaDB are tabled)` };
  const cls = s.str("instance_class");
  if (!cls) return { kind: "unpriced", reason: why(s, "instance_class", "instance class") };
  const multiAz = s.bool("multi_az") ?? false;
  const hourly = rdsHourlyPrice(region, engine, cls, multiAz);
  if (hourly === undefined) return { kind: "unpriced", reason: `no verified price for ${engine} ${cls} ${multiAz ? "Multi-AZ" : "Single-AZ"} in ${region}` };

  const dep = multiAz ? "Multi-AZ" : "Single-AZ";
  const components: CostComponent[] = [{ label: `${cls} ${engine} ${dep} (${hoursLabel})`, monthlyUsd: hourly * HOURS_PER_MONTH }];
  const caveats: string[] = ["Backup storage beyond the free allowance and data transfer are not included"];
  let confidence: PriceConfidence = "high";
  if (RDS_BURSTABLE.test(cls)) caveats.push("Burstable class: CPU-credit surplus charges (unlimited mode) are not included");

  const gb = s.num("allocated_storage");
  const iops = s.num("iops");
  let stype = s.str("storage_type");
  if (!stype && s.get("storage_type").status !== "sensitive") {
    stype = iops ? "io1" : "gp3";
    confidence = "medium";
    caveats.push(`\`storage_type\` not set: assumed ${stype}, the RDS API default`);
  }
  const svc = servicePrices(region);
  const extras = RDS_STORAGE_EXTRAS_USD[region]?.[multiAz ? "multi" : "single"];
  const storageGap = (reason: string) => {
    caveats.push(`storage not priced: ${reason}`);
    confidence = "medium";
  };
  if (gb === undefined) storageGap(why(s, "allocated_storage", "allocated storage"));
  else if (!stype) storageGap("storage type is marked sensitive");
  else if ((stype === "gp2" || stype === "gp3") && svc) {
    const per = (multiAz ? svc.rdsMultiAzStoragePerGBMonth : svc.rdsStoragePerGBMonth)[stype];
    components.push({ label: `${stype} storage ${gb} GB (${dep})`, monthlyUsd: gb * per });
    if (stype === "gp3" && extras) {
      const base = rdsGp3Baseline(gb);
      const extraIops = Math.max(0, (iops ?? base.iops) - base.iops);
      const extraTp = Math.max(0, (s.num("storage_throughput") ?? base.throughputMiBps) - base.throughputMiBps);
      if (extraIops) components.push({ label: `gp3 IOPS above ${base.iops.toLocaleString("en-GB")} (${extraIops.toLocaleString("en-GB")} extra)`, monthlyUsd: extraIops * extras.gp3ExtraIopsMonth });
      if (extraTp) components.push({ label: `gp3 throughput above ${base.throughputMiBps} MiBps (${extraTp} MiBps extra)`, monthlyUsd: extraTp * extras.gp3ExtraMiBpsMonth });
    }
  } else if ((stype === "io1" || stype === "io2") && extras) {
    components.push({ label: `${stype} storage ${gb} GB (${dep})`, monthlyUsd: gb * extras.piopsStoragePerGBMonth });
    if (iops === undefined) storageGap(`${stype} IOPS is not known`);
    else components.push({ label: `${stype} provisioned IOPS (${iops})`, monthlyUsd: iops * extras.piopsPerIopsMonth });
  } else if (stype === "standard" && extras) {
    components.push({ label: `magnetic storage ${gb} GB (${dep})`, monthlyUsd: gb * extras.magneticPerGBMonth });
    caveats.push("Magnetic storage I/O requests are billed per million and not included");
  } else storageGap(`no verified ${stype} storage price in ${region}`);
  return priced(components, confidence, caveats);
};

// ---------------------------------------------------------------- NAT gateways

export const priceNatGateway: Pricer = (s, region) => {
  if (!region) return noRegion();
  const mode = s.str("availability_mode");
  if (mode && mode !== "zonal") return { kind: "unpriced", reason: `${mode} NAT gateways are not priced` };
  const p = NAT_GATEWAY_USD[region];
  if (!p) return { kind: "unpriced", reason: `no verified NAT gateway price in ${region}` };
  return priced([{ label: `NAT gateway (${hoursLabel})`, monthlyUsd: p.perHour * HOURS_PER_MONTH }], "high", [
    `Data processed is extra and usage-based: $${p.perGbProcessed}/GB in ${region} (not included)`,
  ]);
};

// ---------------------------------------------------------------- CloudWatch log groups

export function retentionLabel(days: number | undefined): string {
  return !days ? "never expire" : `${days} days`;
}

export const priceLogGroup: Pricer = (s, region) => {
  const rate = region ? servicePrices(region)?.logsStoragePerGBMonth : undefined;
  const r = rate !== undefined ? ` (stored data $${rate}/GB-month in ${region})` : "";
  void s;
  return { kind: "usage", note: `billed per GB ingested and stored${r}, which the plan can't show` };
};

// ---------------------------------------------------------------- registry

export const PRICERS: Record<string, Pricer> = {
  aws_instance: priceEc2Instance,
  aws_ebs_volume: priceEbsVolume,
  aws_db_instance: priceDbInstance,
  aws_nat_gateway: priceNatGateway,
  aws_cloudwatch_log_group: priceLogGroup,
};

/**
 * AWS resource types with no direct charge of their own. Kept deliberately
 * conservative: anything that can bill (even by usage) is NOT listed here.
 */
export const FREE_AWS_TYPES = new Set([
  "aws_vpc", "aws_subnet", "aws_route_table", "aws_route", "aws_route_table_association", "aws_main_route_table_association",
  "aws_internet_gateway", "aws_egress_only_internet_gateway", "aws_network_acl", "aws_network_acl_rule", "aws_network_acl_association",
  "aws_default_network_acl", "aws_default_route_table", "aws_default_security_group", "aws_default_vpc", "aws_default_subnet",
  "aws_security_group", "aws_security_group_rule", "aws_vpc_security_group_ingress_rule", "aws_vpc_security_group_egress_rule",
  "aws_vpc_dhcp_options", "aws_vpc_dhcp_options_association",
  "aws_iam_role", "aws_iam_policy", "aws_iam_role_policy", "aws_iam_role_policy_attachment", "aws_iam_policy_attachment",
  "aws_iam_user", "aws_iam_user_policy", "aws_iam_user_policy_attachment", "aws_iam_group", "aws_iam_group_policy",
  "aws_iam_group_policy_attachment", "aws_iam_group_membership", "aws_iam_instance_profile", "aws_iam_openid_connect_provider",
  "aws_iam_service_linked_role",
  "aws_key_pair", "aws_launch_template", "aws_placement_group", "aws_volume_attachment",
  "aws_db_subnet_group", "aws_db_parameter_group", "aws_db_option_group", "aws_rds_cluster_parameter_group",
  "aws_s3_bucket_policy", "aws_s3_bucket_public_access_block", "aws_s3_bucket_ownership_controls",
  "aws_s3_bucket_server_side_encryption_configuration", "aws_s3_account_public_access_block",
  "aws_cloudwatch_log_resource_policy", "aws_lambda_permission", "aws_sns_topic_policy", "aws_sqs_queue_policy",
  "aws_ecr_repository_policy", "aws_ecr_lifecycle_policy", "aws_autoscaling_policy",
]);

/** Non-AWS utility providers whose resources never bill. */
export const FREE_PROVIDERS = ["hashicorp/random", "hashicorp/null", "hashicorp/time", "hashicorp/tls", "hashicorp/local", "hashicorp/external", "hashicorp/archive", "terraform.io/builtin/terraform"];
