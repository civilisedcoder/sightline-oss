/**
 * Classify AWS billing usage types into data-transfer directions. Pure.
 *
 * Usage types carry a Region prefix (USE1-, EUW2-, legacy EU- for eu-west-1;
 * none for us-east-1). Only services whose traffic passes through VPC ENIs —
 * and therefore shows up in VPC Flow Logs — are attributed; data transfer of
 * S3, CloudFront and other services outside a VPC is reported separately so
 * nothing is silently dropped or wrongly spread over ENIs.
 */
import { REGION_CODES } from "@/lib/ai-spend/sources/bedrock/invocation-logs/parse";
import type { BillLine } from "./types";

const CODES: Record<string, string> = { ...REGION_CODES, EU: "eu-west-1" };
const CODE = "(EU|[A-Z]{3}\\d)";
const PREFIX_RE = new RegExp(`^${CODE}-`);
const CROSS_RE = new RegExp(`^${CODE}-${CODE}-AWS-(Out|In)-(?:A)?Bytes$`);

/**
 * Services whose data transfer flows through ENIs in the customer's VPCs.
 * CUR product codes and Cost Explorer SERVICE names.
 */
export const VPC_VISIBLE_SERVICES = new Set([
  "AmazonEC2",
  "AmazonVPC",
  "AWSELB",
  "AmazonRDS",
  "AmazonElastiCache",
  "AmazonES",
  "AmazonMSK",
  "AmazonDocDB",
  "AmazonNeptune",
  "AmazonRedshift",
  "AmazonEKS",
  "AmazonECS",
  "AWSLambda",
  "EC2 - Other",
  "Amazon Elastic Compute Cloud - Compute",
  "Amazon Virtual Private Cloud",
  "Amazon Elastic Load Balancing",
  "Amazon Relational Database Service",
  "Amazon ElastiCache",
  "Amazon OpenSearch Service",
  "Amazon Managed Streaming for Apache Kafka",
  "Amazon DocumentDB (with MongoDB compatibility)",
  "Amazon Neptune",
  "Amazon Redshift",
  "Amazon Elastic Container Service for Kubernetes",
  "Amazon Elastic Kubernetes Service",
  "Amazon Elastic Container Service",
  "AWS Lambda",
]);

export interface UsageTypeClass {
  category: BillLine["category"];
  region?: string;
  toRegion?: string;
}

export function regionFromCode(code: string): string | undefined {
  return CODES[code];
}

/**
 * Classify one billing line. `regionHint` (CUR product_region_code) wins over
 * the usage-type prefix. Returns undefined for lines that are not data
 * transfer at all (instance hours, NAT hours, storage…).
 */
export function classifyUsageType(service: string, usageType: string, regionHint?: string): UsageTypeClass | undefined {
  const cross = CROSS_RE.exec(usageType);
  if (cross) {
    const from = regionFromCode(cross[1]);
    const to = regionFromCode(cross[2]);
    const visible = VPC_VISIBLE_SERVICES.has(service);
    if (cross[3] === "In") return { category: "free", region: regionHint || from, toRegion: to };
    return { category: visible ? "cross-region" : "outside-vpc", region: regionHint || from, toRegion: to };
  }
  const pm = PREFIX_RE.exec(usageType);
  const region = regionHint || (pm ? regionFromCode(pm[1]) : "us-east-1");
  const rest = pm ? usageType.slice(pm[0].length) : usageType;
  let category: BillLine["category"] | undefined;
  if (rest === "DataTransfer-Regional-Bytes" || /^DataTransfer-xAZ-(In|Out)-Bytes$/.test(rest)) category = "inter-az";
  else if (rest === "NatGateway-Bytes") category = "nat";
  else if (rest === "DataTransfer-Out-Bytes") category = "internet";
  else if (rest === "DataTransfer-In-Bytes") category = "free";
  else if (/^(VpcEndpoint-Bytes|VpcEndpoint-GWLBE-Bytes|TransitGateway-Bytes|TransitGateway-CrossRegion-Bytes|.*VPN.*Bytes|.*PrivateLink.*Bytes|.*-DirectConnect.*)$/.test(rest)) category = "other-network";
  else if (/DataTransfer|-Bytes$|Bytes-/.test(rest)) category = "outside-vpc";
  if (!category) return undefined;
  if ((category === "inter-az" || category === "nat" || category === "internet") && !VPC_VISIBLE_SERVICES.has(service)) category = "outside-vpc";
  return { category, region };
}

/** Region from a usage-type prefix (no prefix = us-east-1). */
export function usageTypeRegion(usageType: string): string | undefined {
  const pm = PREFIX_RE.exec(usageType);
  return pm ? regionFromCode(pm[1]) : "us-east-1";
}
