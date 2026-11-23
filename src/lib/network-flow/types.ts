/**
 * Network flow cost: data-transfer spend from the bill (CUR 2.0 or Cost
 * Explorer) attributed to VPCs, subnets, ENIs and resources using VPC Flow
 * Logs the customer already delivers (Athena table, CloudWatch Logs or S3).
 * Pure types; no AWS imports (client-safe).
 */
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";

/**
 * Billed data-transfer categories Sightline attributes from flow logs.
 * - inter-az:     DataTransfer-Regional-Bytes / xAZ (same Region, across AZs, peering, public IPs in Region)
 * - nat:          NatGateway-Bytes (NAT gateway data processing, both directions)
 * - internet:     DataTransfer-Out-Bytes (egress to the internet)
 * - cross-region: <SRC>-<DST>-AWS-Out-Bytes (inter-Region egress)
 */
export const BILLED_DIRECTIONS = ["inter-az", "nat", "internet", "cross-region"] as const;
export type BilledDirection = (typeof BILLED_DIRECTIONS)[number];

/** Flow-only classifications that are never billed (or billed elsewhere); shown as GB, £0. */
export const FREE_DIRECTIONS = ["intra-az", "lb-exempt", "gateway-endpoint", "aws-same-region", "inbound", "other"] as const;
export type FreeDirection = (typeof FREE_DIRECTIONS)[number];
export type FlowDirection = BilledDirection | FreeDirection;

export const DIRECTION_LABEL: Record<FlowDirection, string> = {
  "inter-az": "Inter-AZ (same Region)",
  nat: "NAT gateway processing",
  internet: "Internet egress",
  "cross-region": "Cross-Region",
  "intra-az": "Same AZ (free)",
  "lb-exempt": "ALB/CLB, PrivateLink or Transit Gateway across AZs (free)",
  "gateway-endpoint": "S3/DynamoDB via gateway endpoint (free)",
  "aws-same-region": "S3/DynamoDB in Region without NAT (free)",
  inbound: "Inbound from internet or other Region (free)",
  other: "Unclassified (VPN, Direct Connect, unknown private peer)",
};

/** Where the customer's flow logs are read from (all in their account, read-only). */
export type NetworkFlowConfig =
  | {
      source: "athena";
      database: string;
      table: string;
      workgroup: string;
      region: string;
      /** Partition pruning for the flow log table (the `start` column is always filtered too). */
      partition: "none" | "dt-dash" | "dt-slash" | "day-slash" | "ymd";
    }
  | {
      source: "logs-insights";
      region: string;
      logGroups: string[];
    }
  | {
      source: "s3";
      region: string;
      bucket: string;
      /** Key prefix before AWSLogs/ ("" for none). */
      prefix: string;
      /** Hive-compatible S3 prefixes (aws-account-id=…/aws-service=vpcflowlogs/…). */
      hive: boolean;
    };
export type NetworkFlowSource = NetworkFlowConfig["source"];

/** One aggregated flow-log row (bytes summed over the window). */
export interface FlowAggregate {
  interfaceId: string;
  srcaddr: string;
  dstaddr: string;
  /** v5 flow-direction; absent in the default (v2) format. */
  flowDirection?: "ingress" | "egress";
  pktSrcService?: string;
  pktDstService?: string;
  /** v5 traffic-path (1–8). */
  trafficPath?: number;
  bytes: number;
}

export interface FlowReadResult {
  rows: FlowAggregate[];
  warnings: string[];
  /** Rows dropped by a row cap (their bytes stay unattributed). */
  truncated: boolean;
  /** Athena bytes scanned / Logs Insights bytes scanned / S3 object bytes read. */
  bytesScanned?: number;
  objectsRead?: number;
  /** Fields available in the source (to explain which classifications were possible). */
  fields: string[];
}

/** Billed data-transfer line (window total) from CUR or Cost Explorer. */
export interface BillLine {
  region: string;
  /** Destination Region for cross-region lines. */
  toRegion?: string;
  service: string;
  usageType: string;
  /** Billed direction, "free" for $0 lines (In-Bytes), or "outside-vpc" for lines flow logs can't see. */
  category: BilledDirection | "free" | "outside-vpc" | "other-network";
  usageGb: number;
  cost: number;
  /** CUR only (line_item_resource_id), e.g. a NAT gateway ARN. */
  resourceId?: string;
}

export interface BillSummary {
  source: "cur" | "cost-explorer" | "fixture";
  currency: string;
  lines: BillLine[];
  warnings: string[];
  bytesScanned?: number;
}

/** Attributed cost for one entity (ENI, resource, subnet or VPC). */
export interface CostBucket {
  key: string;
  label: string;
  region: string;
  vpcId?: string;
  subnetId?: string;
  az?: string;
  resourceType?: string;
  /** GB observed in flow logs per direction (free directions included). */
  gb: Partial<Record<FlowDirection, number>>;
  /** Attributed bill cost per billed direction. */
  cost: Partial<Record<BilledDirection, number>>;
  totalCost: number;
  totalGb: number;
}

export interface DirectionSummary {
  direction: BilledDirection;
  region: string;
  billedCost: number;
  billedGb: number;
  observedGb: number;
  attributedCost: number;
  unattributedCost: number;
  /** Effective billed rate per GB (cost / usage), or undefined when nothing was billed. */
  ratePerGb?: number;
  /** Observed GB were scaled down to the billed volume (observed > billed). */
  scaled: boolean;
}

export interface TopTalker {
  from: string;
  fromLabel: string;
  to: string;
  toLabel: string;
  direction: FlowDirection;
  region: string;
  gb: number;
  cost: number;
}

export interface CoverageNote {
  region: string;
  vpcId: string;
  hasFlowLog: boolean;
  detail?: string;
}

export interface NetworkFlowReport {
  source: NetworkFlowSource | "fixture";
  billSource: BillSummary["source"];
  currency: string;
  window: { start: string; end: string; days: number };
  regions: string[];
  directions: DirectionSummary[];
  totals: { billedCost: number; attributedCost: number; unattributedCost: number; outsideVpcCost: number; otherNetworkCost: number };
  byVpc: CostBucket[];
  bySubnet: CostBucket[];
  byResource: CostBucket[];
  byEni: CostBucket[];
  topTalkers: TopTalker[];
  opportunities: CostOpportunity[];
  coverage: CoverageNote[];
  /** Bill lines flow logs can't see (S3, CloudFront, …) and other network lines (endpoints, TGW). */
  billOutsideVpc: { service: string; usageType: string; region: string; cost: number; usageGb: number }[];
  flow: { rows: number; truncated: boolean; fields: string[]; bytesScanned?: number; objectsRead?: number; unknownInterfaces: number; skippedNatRows: number };
  warnings: string[];
  generatedAt: string;
}
