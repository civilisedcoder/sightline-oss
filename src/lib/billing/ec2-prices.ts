/**
 * Verified EC2 On-Demand Linux prices (USD/hour), shared tenancy, no pre-installed
 * software, and EBS volume prices (USD per GB-month), per region.
 *
 * Source: AWS Price List API (pricing:GetProducts, AmazonEC2, us-east-1 endpoint),
 * checked 14 Oct 2026. Filters: operatingSystem=Linux, tenancy=Shared,
 * preInstalledSw=NA, capacitystatus=Used, licenseModel=No License required;
 * EBS from productFamily=Storage (EBS:VolumeUsage.*). Types or regions not listed
 * have no verified price, so savings that depend on them are reported as unknown.
 *
 * These tables are the BUNDLED baseline. Lookups go through the price layer
 * (src/lib/pricing/active.ts): prices from the weekly AWS Price List sync win
 * where they exist, these fill the rest.
 */
import { priceOf } from "@/lib/pricing/active";
import { K } from "@/lib/pricing/keys";

export const EC2_ON_DEMAND_LINUX_USD_PER_HOUR: Record<string, Record<string, number>> = {
  "eu-west-2": {
    "c4.large": 0.119,
    "c4.xlarge": 0.237,
    "c4.2xlarge": 0.476,
    "c4.4xlarge": 0.95,
    "c5.large": 0.101,
    "c5.xlarge": 0.202,
    "c5.2xlarge": 0.404,
    "c5.4xlarge": 0.808,
    "c6i.large": 0.101,
    "c6i.xlarge": 0.202,
    "c6i.2xlarge": 0.404,
    "c6i.4xlarge": 0.808,
    "m4.large": 0.116,
    "m4.xlarge": 0.232,
    "m4.2xlarge": 0.464,
    "m4.4xlarge": 0.928,
    "m5.large": 0.111,
    "m5.xlarge": 0.222,
    "m5.2xlarge": 0.444,
    "m5.4xlarge": 0.888,
    "m6i.large": 0.111,
    "m6i.xlarge": 0.222,
    "m6i.2xlarge": 0.444,
    "m6i.4xlarge": 0.888,
    "m7i.large": 0.11655,
    "m7i.xlarge": 0.2331,
    "m7i.2xlarge": 0.4662,
    "m7i.4xlarge": 0.9324,
    "r4.large": 0.156,
    "r4.xlarge": 0.312,
    "r4.2xlarge": 0.624,
    "r4.4xlarge": 1.248,
    "r5.large": 0.148,
    "r5.xlarge": 0.296,
    "r5.2xlarge": 0.592,
    "r5.4xlarge": 1.184,
    "r6i.large": 0.148,
    "r6i.xlarge": 0.296,
    "r6i.2xlarge": 0.592,
    "r6i.4xlarge": 1.184,
    "t2.nano": 0.0066,
    "t2.micro": 0.0132,
    "t2.small": 0.026,
    "t2.medium": 0.052,
    "t2.large": 0.1056,
    "t2.xlarge": 0.2112,
    "t2.2xlarge": 0.4224,
    "t3.nano": 0.0059,
    "t3.micro": 0.0118,
    "t3.small": 0.0236,
    "t3.medium": 0.0472,
    "t3.large": 0.0944,
    "t3.xlarge": 0.1888,
    "t3.2xlarge": 0.3776,
    "t3a.nano": 0.0053,
    "t3a.micro": 0.0106,
    "t3a.small": 0.0212,
    "t3a.medium": 0.0425,
    "t3a.large": 0.085,
    "t3a.xlarge": 0.1699,
    "t3a.2xlarge": 0.3398,
    "t4g.nano": 0.0047,
    "t4g.micro": 0.0094,
    "t4g.small": 0.0188,
    "t4g.medium": 0.0376,
    "t4g.large": 0.0752,
    "t4g.xlarge": 0.1504,
    "t4g.2xlarge": 0.3008,
  },
  "us-east-1": {
    "c3.large": 0.105,
    "c3.xlarge": 0.21,
    "c3.2xlarge": 0.42,
    "c3.4xlarge": 0.84,
    "c4.large": 0.1,
    "c4.xlarge": 0.199,
    "c4.2xlarge": 0.398,
    "c4.4xlarge": 0.796,
    "c5.large": 0.085,
    "c5.xlarge": 0.17,
    "c5.2xlarge": 0.34,
    "c5.4xlarge": 0.68,
    "c6i.large": 0.085,
    "c6i.xlarge": 0.17,
    "c6i.2xlarge": 0.34,
    "c6i.4xlarge": 0.68,
    "m3.large": 0.133,
    "m3.xlarge": 0.266,
    "m3.2xlarge": 0.532,
    "m4.large": 0.1,
    "m4.xlarge": 0.2,
    "m4.2xlarge": 0.4,
    "m4.4xlarge": 0.8,
    "m5.large": 0.096,
    "m5.xlarge": 0.192,
    "m5.2xlarge": 0.384,
    "m5.4xlarge": 0.768,
    "m6i.large": 0.096,
    "m6i.xlarge": 0.192,
    "m6i.2xlarge": 0.384,
    "m6i.4xlarge": 0.768,
    "m7i.large": 0.1008,
    "m7i.xlarge": 0.2016,
    "m7i.2xlarge": 0.4032,
    "m7i.4xlarge": 0.8064,
    "r3.large": 0.166,
    "r3.xlarge": 0.333,
    "r3.2xlarge": 0.665,
    "r3.4xlarge": 1.33,
    "r4.large": 0.133,
    "r4.xlarge": 0.266,
    "r4.2xlarge": 0.532,
    "r4.4xlarge": 1.064,
    "r5.large": 0.126,
    "r5.xlarge": 0.252,
    "r5.2xlarge": 0.504,
    "r5.4xlarge": 1.008,
    "r6i.large": 0.126,
    "r6i.xlarge": 0.252,
    "r6i.2xlarge": 0.504,
    "r6i.4xlarge": 1.008,
    "t2.nano": 0.0058,
    "t2.micro": 0.0116,
    "t2.small": 0.023,
    "t2.medium": 0.0464,
    "t2.large": 0.0928,
    "t2.xlarge": 0.1856,
    "t2.2xlarge": 0.3712,
    "t3.nano": 0.0052,
    "t3.micro": 0.0104,
    "t3.small": 0.0208,
    "t3.medium": 0.0416,
    "t3.large": 0.0832,
    "t3.xlarge": 0.1664,
    "t3.2xlarge": 0.3328,
    "t3a.nano": 0.0047,
    "t3a.micro": 0.0094,
    "t3a.small": 0.0188,
    "t3a.medium": 0.0376,
    "t3a.large": 0.0752,
    "t3a.xlarge": 0.1504,
    "t3a.2xlarge": 0.3008,
    "t4g.nano": 0.0042,
    "t4g.micro": 0.0084,
    "t4g.small": 0.0168,
    "t4g.medium": 0.0336,
    "t4g.large": 0.0672,
    "t4g.xlarge": 0.1344,
    "t4g.2xlarge": 0.2688,
  },
};

export const EBS_USD_PER_GB_MONTH: Record<string, Record<string, number>> = {
  "us-east-1": { gp2: 0.1, gp3: 0.08, io1: 0.125, io2: 0.125, st1: 0.045, sc1: 0.015, standard: 0.05 },
  "eu-west-2": { gp2: 0.116, gp3: 0.0928, io1: 0.145, io2: 0.145, st1: 0.053, sc1: 0.0174, standard: 0.058 },
};

/** Verified hourly On-Demand Linux price, or undefined when not tabled. */
export function ec2HourlyPrice(region: string, instanceType: string | undefined): number | undefined {
  if (!instanceType) return undefined;
  return priceOf(K.ec2(region, instanceType));
}

/**
 * gp3 provisioned performance above the included 3,000 IOPS / 125 MiB/s.
 * Source: AWS public price list (EBS:VolumeP-IOPS.gp3, EBS:VolumeP-Throughput.gp3), checked 29 Oct 2026:
 * us-east-1 $0.005/IOPS-month and $40.96/GiBps-month ($0.04/MiBps); eu-west-2 $0.0058 and $47.5136 ($0.0464/MiBps).
 */
export const GP3_PERFORMANCE_USD: Record<string, { perIopsMonth: number; perMiBpsMonth: number }> = {
  "us-east-1": { perIopsMonth: 0.005, perMiBpsMonth: 0.04 },
  "eu-west-2": { perIopsMonth: 0.0058, perMiBpsMonth: 0.0464 },
};
export const GP3_INCLUDED = { iops: 3000, throughputMiBps: 125 };

/** gp3 provisioned IOPS / throughput prices for a region (synced, else bundled), or undefined. */
export function gp3PerformancePrice(region: string): { perIopsMonth: number; perMiBpsMonth: number } | undefined {
  const perIopsMonth = priceOf(K.gp3Iops(region));
  const perMiBpsMonth = priceOf(K.gp3MiBps(region));
  return perIopsMonth === undefined || perMiBpsMonth === undefined ? undefined : { perIopsMonth, perMiBpsMonth };
}

/** Verified EBS storage price per GB-month (excludes provisioned IOPS/throughput), or undefined. */
export function ebsGbMonthPrice(region: string, volumeType: string | undefined): number | undefined {
  if (!volumeType) return undefined;
  return priceOf(K.ebs(region, volumeType));
}

/** Size ladder used for "one size down" rightsizing within a family. */
export const SIZE_LADDER = ["nano", "micro", "small", "medium", "large", "xlarge", "2xlarge", "4xlarge", "8xlarge", "12xlarge", "16xlarge", "24xlarge"];

/** "m5.xlarge" → "m5.large"; undefined for the smallest size or unknown sizes. */
export function oneSizeDown(instanceType: string): string | undefined {
  const [family, size] = instanceType.split(".");
  const i = SIZE_LADDER.indexOf(size ?? "");
  if (!family || i <= 0) return undefined;
  return `${family}.${SIZE_LADDER[i - 1]}`;
}

/** Current-generation like-for-like replacement for a previous-generation family (same size). */
export const CURRENT_GEN_REPLACEMENT: Record<string, string> = {
  t1: "t3", t2: "t3", m1: "m5", m3: "m5", m4: "m5", c3: "c5", c4: "c5", r3: "r5", r4: "r5",
};
