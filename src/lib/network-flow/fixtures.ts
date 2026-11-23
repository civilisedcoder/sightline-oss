/**
 * Demo network: one eu-west-2 VPC with a single NAT gateway shared by two AZs,
 * an API tier talking to RDS across AZs, S3 traffic through the NAT and some
 * internet egress. The bill is built from the same volumes at realistic GBP
 * rates, so the demo reconciles the way a real account would.
 */
import { attribute, natHourRates } from "./attribute";
import { emptyTopology, type EniInfo, type Topology } from "./topology";
import { parseCidr } from "./parse";
import type { BillLine, FlowAggregate, NetworkFlowReport } from "./types";

const R = "eu-west-2";
const GB = 1024 ** 3;

export function fixtureTopology(): Topology {
  const t = emptyTopology([R]);
  const subnets: [string, string, string][] = [
    ["subnet-0pubA", "10.20.0.0/24", "eu-west-2a"],
    ["subnet-0pubB", "10.20.1.0/24", "eu-west-2b"],
    ["subnet-0privA", "10.20.10.0/24", "eu-west-2a"],
    ["subnet-0privB", "10.20.11.0/24", "eu-west-2b"],
  ];
  for (const [id, cidr, az] of subnets) t.subnets.set(id, { id, region: R, vpcId: "vpc-0demo", az, cidr: parseCidr(cidr), cidrText: cidr });
  t.vpcs.add(`${R}|vpc-0demo`);
  t.vpcs.add(`${R}|vpc-0sandbox`);
  t.routeTables.push(
    { id: "rtb-0public", region: R, vpcId: "vpc-0demo", main: false, subnetIds: ["subnet-0pubA", "subnet-0pubB"], defaultRoute: { kind: "igw", id: "igw-0demo" } },
    { id: "rtb-0private", region: R, vpcId: "vpc-0demo", main: true, subnetIds: ["subnet-0privA", "subnet-0privB"], defaultRoute: { kind: "nat", id: "nat-0shared" } }
  );
  t.nats.set("nat-0shared", { id: "nat-0shared", region: R, vpcId: "vpc-0demo", subnetId: "subnet-0pubA", az: "eu-west-2a", eniIds: ["eni-0nat"] });
  const eni = (id: string, subnetId: string, ip: string, resourceType: string, resourceId: string, publicIp?: string): EniInfo => {
    const s = t.subnets.get(subnetId)!;
    const e: EniInfo = { id, region: R, az: s.az, vpcId: s.vpcId, subnetId, interfaceType: resourceType === "NAT gateway" ? "nat_gateway" : "interface", resourceId, resourceType, privateIps: [ip], publicIps: publicIp ? [publicIp] : [] };
    t.enis.set(id, e);
    for (const x of [ip, ...(publicIp ? [publicIp] : [])]) t.ipIndex.set(x, e);
    return e;
  };
  eni("eni-0nat", "subnet-0pubA", "10.20.0.5", "NAT gateway", "nat-0shared", "18.130.0.10");
  eni("eni-0alb", "subnet-0pubA", "10.20.0.20", "Application Load Balancer", "app/web/50dc6c495c0c9188");
  eni("eni-0apiA", "subnet-0privA", "10.20.10.10", "EC2 instance", "i-0api-a");
  eni("eni-0apiB", "subnet-0privB", "10.20.11.10", "EC2 instance", "i-0api-b");
  eni("eni-0db", "subnet-0privA", "10.20.10.50", "RDS instance", "eni-0db");
  eni("eni-0kafka", "subnet-0privB", "10.20.11.20", "EC2 instance", "i-0kafka-b");
  eni("eni-0bastion", "subnet-0pubB", "10.20.1.30", "EC2 instance", "i-0bastion", "18.130.5.5");
  t.prefixLists.set(R, { s3: [parseCidr("52.95.148.0/23")!, parseCidr("3.5.244.0/22")!], dynamodb: [parseCidr("52.94.24.0/23")!] });
  t.flowLogs.push({ id: "fl-0demo", region: R, resourceId: "vpc-0demo", destinationType: "s3", destination: "arn:aws:s3:::demo-flow-logs", status: "ACTIVE" });
  return t;
}

const g = (n: number) => Math.round(n * GB);

export function fixtureFlows(): FlowAggregate[] {
  const f = (interfaceId: string, srcaddr: string, dstaddr: string, gb: number, flowDirection: "ingress" | "egress", pktDstService?: string): FlowAggregate => ({ interfaceId, srcaddr, dstaddr, bytes: g(gb), flowDirection, ...(pktDstService ? { pktDstService } : {}) });
  return [
    // API (AZ b) ↔ RDS (AZ a): billed on both sides.
    f("eni-0apiB", "10.20.11.10", "10.20.10.50", 180, "egress"),
    f("eni-0apiB", "10.20.10.50", "10.20.11.10", 900, "ingress"),
    f("eni-0db", "10.20.11.10", "10.20.10.50", 180, "ingress"),
    f("eni-0db", "10.20.10.50", "10.20.11.10", 900, "egress"),
    // Kafka (AZ b) → API (AZ a).
    f("eni-0kafka", "10.20.11.20", "10.20.10.10", 420, "egress"),
    f("eni-0apiA", "10.20.11.20", "10.20.10.10", 420, "ingress"),
    // S3 downloads through the shared NAT (AZ a); AZ b also crosses to the NAT.
    f("eni-0apiA", "52.95.148.20", "10.20.10.10", 1600, "ingress"),
    f("eni-0apiA", "10.20.10.10", "52.95.148.20", 40, "egress"),
    f("eni-0apiB", "3.5.245.9", "10.20.11.10", 1100, "ingress"),
    f("eni-0apiB", "10.20.11.10", "3.5.245.9", 25, "egress"),
    // Internet APIs through the NAT from AZ b.
    f("eni-0apiB", "10.20.11.10", "34.120.1.1", 260, "egress"),
    f("eni-0apiB", "34.120.1.1", "10.20.11.10", 640, "ingress"),
    // ALB ↔ targets across AZs: free.
    f("eni-0alb", "10.20.0.20", "10.20.11.10", 300, "egress"),
    f("eni-0apiB", "10.20.0.20", "10.20.11.10", 300, "ingress"),
    // Bastion with a public IP: internet egress via the IGW.
    f("eni-0bastion", "10.20.1.30", "81.2.69.160", 12, "egress"),
    // Same-AZ traffic: free.
    f("eni-0apiA", "10.20.10.10", "10.20.10.50", 75, "egress"),
    // NAT ENI records are skipped (counted on the source ENIs).
    f("eni-0nat", "10.20.0.5", "52.95.148.20", 40, "egress"),
    // An interface that no longer exists.
    f("eni-0gone", "10.20.11.99", "10.20.10.50", 30, "egress"),
  ];
}

/** GBP bill for the same 14 days (a little more than flow logs saw: some VPCs have no flow log). */
export function fixtureBill(): { lines: BillLine[]; natHours: { region: string; usageType: string; cost: number; usage: number }[] } {
  const line = (category: BillLine["category"], service: string, usageType: string, usageGb: number, rate: number): BillLine => ({ region: R, service, usageType, category, usageGb, cost: Math.round(usageGb * rate * 100) / 100 });
  return {
    lines: [
      line("inter-az", "AmazonEC2", "EUW2-DataTransfer-Regional-Bytes", 6400, 0.0079),
      line("nat", "AmazonEC2", "EUW2-NatGateway-Bytes", 4000, 0.0393),
      line("internet", "AmazonEC2", "EUW2-DataTransfer-Out-Bytes", 300, 0.0707),
      line("cross-region", "AmazonEC2", "EUW2-USE1-AWS-Out-Bytes", 50, 0.0157),
      line("outside-vpc", "AmazonS3", "EUW2-DataTransfer-Out-Bytes", 120, 0.0707),
      line("other-network", "AmazonVPC", "EUW2-VpcEndpoint-Bytes", 200, 0.0079),
      line("free", "AmazonEC2", "EUW2-DataTransfer-In-Bytes", 900, 0),
    ],
    natHours: [{ region: R, usageType: "EUW2-NatGateway-Hours", cost: Math.round(336 * 0.0393 * 100) / 100, usage: 336 }],
  };
}

export function fixtureNetworkFlowReport(currency = "GBP", now = new Date()): NetworkFlowReport {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  const start = new Date(end.getTime() - 14 * 86_400_000);
  const bill = fixtureBill();
  const report = attribute({
    flow: { rows: fixtureFlows(), warnings: [], truncated: false, fields: ["interface_id", "srcaddr", "dstaddr", "flow_direction", "pkt_dst_aws_service"], objectsRead: 336 },
    bill: { source: "fixture", currency, lines: bill.lines, warnings: [] },
    topo: fixtureTopology(),
    window: { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) },
    source: "fixture",
    accountId: "123456789012",
    natHourRate: natHourRates(bill.natHours),
    now,
  });
  return report;
}
