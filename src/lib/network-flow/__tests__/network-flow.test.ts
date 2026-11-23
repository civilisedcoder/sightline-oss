import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { GetQueryExecutionCommand, GetQueryResultsCommand, StartQueryExecutionCommand } from "@aws-sdk/client-athena";
import { GetCostAndUsageCommand } from "@aws-sdk/client-cost-explorer";
import {
  DescribeFlowLogsCommand,
  DescribeManagedPrefixListsCommand,
  DescribeNatGatewaysCommand,
  DescribeNetworkInterfacesCommand,
  DescribeRouteTablesCommand,
  DescribeSubnetsCommand,
  DescribeVpcEndpointsCommand,
  GetManagedPrefixListEntriesCommand,
} from "@aws-sdk/client-ec2";
import { GetObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { classifyUsageType, usageTypeRegion } from "@/lib/network-flow/usage-types";
import { networkFlowConfigFromEnv, validateNetworkFlowConfig } from "@/lib/network-flow/config";
import { cidrContains, DEFAULT_LOG_FORMAT, FlowAggregator, ipv4ToInt, isPrivateAddress, parseCidr, parseFlowLine, parseLogFormat } from "@/lib/network-flow/parse";
import { eniResource, emptyTopology, loadRegion, TOPOLOGY_ACTIONS, type Ec2Factory, type Topology } from "@/lib/network-flow/topology";
import { classifyFlow } from "@/lib/network-flow/classify";
import { attribute, natHourRates, MIN_CHATTER_SAVING } from "@/lib/network-flow/attribute";
import { buildCurTransferQuery, fetchCeTransfer, fetchCurTransfer, toBillLines } from "@/lib/network-flow/bill";
import { buildFlowAggregateQuery, buildFlowColumnsQuery, buildInsightsQuery, readAthenaFlows, readInsightsFlows, readS3Flows, s3DayPrefix, LOGS_INSIGHTS_ROW_LIMIT } from "@/lib/network-flow/sources";
import { buildNetworkFlowReport, getNetworkFlowReport, networkFlowWindow, NetworkFlowNotConfigured, clearNetworkFlowCache } from "@/lib/network-flow/service";
import { fixtureBill, fixtureFlows, fixtureNetworkFlowReport, fixtureTopology } from "@/lib/network-flow/fixtures";
import type { BillLine, FlowAggregate, NetworkFlowConfig } from "@/lib/network-flow/types";
import { applyAwsPatch, initialAwsSetup, SetupPatchError } from "@/lib/setup/state";
import { logsApi } from "@/lib/scan-engine/logs-api";

const GB = 1024 ** 3;
const R = "eu-west-2";
const W = { start: "2026-10-27", end: "2026-11-10" };
const noSleep = async () => {};
const row = (interfaceId: string, srcaddr: string, dstaddr: string, gb: number, flowDirection?: "ingress" | "egress"): FlowAggregate => ({ interfaceId, srcaddr, dstaddr, bytes: Math.round(gb * GB), ...(flowDirection ? { flowDirection } : {}) });
const bill = (lines: BillLine[], currency = "GBP") => ({ source: "fixture" as const, currency, lines, warnings: [] });
const line = (category: BillLine["category"], usageType: string, usageGb: number, rate: number, service = "AmazonEC2", region = R): BillLine => ({ region, service, usageType, category, usageGb, cost: usageGb * rate });
const flow = (rows: FlowAggregate[]) => ({ rows, warnings: [], truncated: false, fields: ["interface_id", "srcaddr", "dstaddr", "flow_direction"] });
const near = (a: number, b: number, eps = 0.011) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

describe("network flow: billing usage types", () => {
  it("classifies data-transfer usage types by Region prefix (none = us-east-1, legacy EU = eu-west-1)", () => {
    assert.deepEqual(classifyUsageType("AmazonEC2", "EUW2-DataTransfer-Regional-Bytes"), { category: "inter-az", region: "eu-west-2" });
    assert.deepEqual(classifyUsageType("EC2 - Other", "NatGateway-Bytes"), { category: "nat", region: "us-east-1" });
    assert.deepEqual(classifyUsageType("AmazonEC2", "EU-DataTransfer-Out-Bytes"), { category: "internet", region: "eu-west-1" });
    assert.deepEqual(classifyUsageType("AmazonEC2", "USE2-DataTransfer-xAZ-In-Bytes"), { category: "inter-az", region: "us-east-2" });
    assert.deepEqual(classifyUsageType("AmazonEC2", "APN1-DataTransfer-In-Bytes"), { category: "free", region: "ap-northeast-1" });
  });
  it("cross-Region egress is billed on the source Region; inbound is free", () => {
    assert.deepEqual(classifyUsageType("AmazonEC2", "EUW2-USE1-AWS-Out-Bytes"), { category: "cross-region", region: "eu-west-2", toRegion: "us-east-1" });
    assert.deepEqual(classifyUsageType("AmazonEC2", "USE1-EU-AWS-In-Bytes"), { category: "free", region: "us-east-1", toRegion: "eu-west-1" });
    assert.equal(classifyUsageType("AmazonS3", "EUW2-USE1-AWS-Out-Bytes")?.category, "outside-vpc");
  });
  it("services outside a VPC (S3, CloudFront) are never spread over ENIs", () => {
    assert.equal(classifyUsageType("AmazonS3", "EUW2-DataTransfer-Out-Bytes")?.category, "outside-vpc");
    assert.equal(classifyUsageType("Amazon CloudFront", "EU-DataTransfer-Out-Bytes")?.category, "outside-vpc");
    assert.equal(classifyUsageType("AmazonEC2", "EUW2-DataTransfer-Out-OBytes")?.category, "outside-vpc");
  });
  it("endpoint and Transit Gateway processing is other-network; non-transfer rows are ignored", () => {
    assert.equal(classifyUsageType("AmazonVPC", "EUW2-VpcEndpoint-Bytes")?.category, "other-network");
    assert.equal(classifyUsageType("AmazonVPC", "TransitGateway-Bytes")?.category, "other-network");
    assert.equal(classifyUsageType("AmazonEC2", "EUW2-NatGateway-Hours"), undefined);
    assert.equal(classifyUsageType("AmazonEC2", "EUW2-BoxUsage:m5.large"), undefined);
    assert.equal(usageTypeRegion("EUW2-NatGateway-Hours"), "eu-west-2");
    assert.equal(usageTypeRegion("NatGateway-Hours"), "us-east-1");
  });
  it("CUR product_region_code wins over the prefix", () => {
    assert.equal(classifyUsageType("AmazonEC2", "DataTransfer-Regional-Bytes", "eu-central-1")?.region, "eu-central-1");
  });
});

describe("network flow: source config", () => {
  it("validates each source and rejects unsafe identifiers", () => {
    assert.deepEqual(validateNetworkFlowConfig({ source: "athena", database: "flow_db", table: "vpc_flow_logs", workgroup: "sightline-cur", region: R }), {
      ok: true,
      config: { source: "athena", database: "flow_db", table: "vpc_flow_logs", workgroup: "sightline-cur", region: R, partition: "none" },
    });
    assert.equal(validateNetworkFlowConfig({ source: "athena", database: "x; DROP", table: "t", workgroup: "w", region: R }).ok, false);
    assert.equal(validateNetworkFlowConfig({ source: "athena", database: "d", table: "t", workgroup: "w", region: R, partition: "weekly" }).ok, false);
    const li = validateNetworkFlowConfig({ source: "logs-insights", region: R, logGroups: "/vpc/a, /vpc/b,/vpc/a" });
    assert.ok(li.ok && li.config.source === "logs-insights" && li.config.logGroups.length === 2);
    assert.equal(validateNetworkFlowConfig({ source: "logs-insights", region: R, logGroups: [] }).ok, false);
    assert.equal(validateNetworkFlowConfig({ source: "logs-insights", region: R, logGroups: ["bad name!"] }).ok, false);
    const s3 = validateNetworkFlowConfig({ source: "s3", region: R, bucket: "my-flow-logs", prefix: "/vpc/", hive: "true" });
    assert.deepEqual(s3.ok && s3.config, { source: "s3", region: R, bucket: "my-flow-logs", prefix: "vpc", hive: true });
    assert.equal(validateNetworkFlowConfig({ source: "s3", region: R, bucket: "b", prefix: "" }).ok, false);
    assert.equal(validateNetworkFlowConfig({ source: "s3", region: R, bucket: "my-bucket", prefix: "../x" }).ok, false);
    assert.equal(validateNetworkFlowConfig({ source: "kinesis", region: R }).ok, false);
    assert.equal(validateNetworkFlowConfig({ source: "s3", region: "mars-1", bucket: "my-bucket" }).ok, false);
  });
  it("reads in-account env config", () => {
    assert.equal(networkFlowConfigFromEnv({} as NodeJS.ProcessEnv), undefined);
    assert.deepEqual(networkFlowConfigFromEnv({ SIGHTLINE_FLOW_LOGS_SOURCE: "logs-insights", SIGHTLINE_FLOW_LOGS_REGION: R, SIGHTLINE_FLOW_LOGS_LOG_GROUPS: "/vpc/flow" } as unknown as NodeJS.ProcessEnv), { source: "logs-insights", region: R, logGroups: ["/vpc/flow"] });
  });
  it("is saved through the AWS setup patch (admin PUT /api/setup/aws) and can be cleared", () => {
    const s0 = initialAwsSetup();
    const s1 = applyAwsPatch(s0, { networkFlow: { source: "s3", region: R, bucket: "my-flow-logs" } });
    assert.equal(s1.networkFlow?.source, "s3");
    assert.throws(() => applyAwsPatch(s0, { networkFlow: { source: "s3", region: R, bucket: "B!" } }), SetupPatchError);
    assert.equal(applyAwsPatch(s1, { networkFlow: null }).networkFlow, undefined);
  });
});

describe("network flow: flow log parsing", () => {
  const fields = parseLogFormat("${version} ${interface-id} ${srcaddr} ${dstaddr} ${bytes} ${start} ${action} ${log-status} ${flow-direction} ${pkt-dst-aws-service}");
  it("parses LogFormat and refuses formats without the fields attribution needs", () => {
    assert.deepEqual(parseLogFormat(DEFAULT_LOG_FORMAT).slice(0, 4), ["version", "account_id", "interface_id", "srcaddr"]);
    assert.throws(() => parseLogFormat("${version} ${srcaddr} ${dstaddr}"), /interface-id/);
    assert.throws(() => parseLogFormat("${version} $(whoami)"), /Unsupported/);
  });
  it("keeps accepted OK records, skips headers, REJECT, NODATA, malformed and out-of-window lines", () => {
    const win = { startSec: 1000, endSec: 2000 };
    const ok = parseFlowLine("5 eni-1 10.0.0.1 52.95.148.9 4096 1500 ACCEPT OK egress S3", fields, win);
    assert.deepEqual(ok, { interfaceId: "eni-1", srcaddr: "10.0.0.1", dstaddr: "52.95.148.9", bytes: 4096, flowDirection: "egress", pktDstService: "S3", start: 1500 });
    assert.equal(parseFlowLine("version interface-id srcaddr dstaddr bytes start action log-status flow-direction pkt-dst-aws-service", fields), "header");
    assert.equal(parseFlowLine("5 eni-1 10.0.0.1 10.0.0.2 10 1500 REJECT OK egress -", fields), "rejected");
    assert.equal(parseFlowLine("5 eni-1 - - - 1500 - NODATA - -", fields), "no-data");
    assert.equal(parseFlowLine("5 eni-1 10.0.0.1", fields), "malformed");
    assert.equal(parseFlowLine("5 eni-1 10.0.0.1 10.0.0.2 10 2500 ACCEPT OK egress -", fields, win), "out-of-window");
  });
  it("aggregates bytes per flow key and caps distinct keys (overflow is counted, not lost silently)", () => {
    const a = new FlowAggregator(1);
    a.add(parseFlowLine("5 eni-1 10.0.0.1 10.0.0.2 10 1500 ACCEPT OK egress -", fields));
    a.add(parseFlowLine("5 eni-1 10.0.0.1 10.0.0.2 15 1600 ACCEPT OK egress -", fields));
    a.add(parseFlowLine("5 eni-2 10.0.0.3 10.0.0.2 7 1600 ACCEPT OK egress -", fields));
    a.add("header");
    assert.equal(a.rows.size, 1);
    assert.equal([...a.rows.values()][0].bytes, 25);
    assert.equal(a.droppedBytes, 7);
    assert.equal(a.skipped.header, 1);
  });
  it("IPv4 / CIDR helpers", () => {
    assert.equal(ipv4ToInt("10.0.0.1"), 167772161);
    assert.equal(ipv4ToInt("10.0.0.256"), undefined);
    assert.ok(cidrContains(parseCidr("52.95.148.0/23")!, ipv4ToInt("52.95.149.200")!));
    assert.ok(!cidrContains(parseCidr("52.95.148.0/23")!, ipv4ToInt("52.95.150.1")!));
    assert.ok(isPrivateAddress("172.20.1.1") && isPrivateAddress("100.64.0.9") && isPrivateAddress("fd00::1"));
    assert.ok(!isPrivateAddress("8.8.8.8") && !isPrivateAddress("172.32.0.1"));
  });
});

describe("network flow: topology", () => {
  it("maps ENIs to their owning resources from AWS-set fields", () => {
    const nat = new Map([["eni-n", "nat-1"]]);
    const r = (e: object) => eniResource({ NetworkInterfaceId: "eni-x", ...e } as never, nat);
    assert.deepEqual(eniResource({ NetworkInterfaceId: "eni-n" } as never, nat), { resourceId: "nat-1", resourceType: "NAT gateway" });
    assert.deepEqual(r({ Attachment: { InstanceId: "i-1" } }), { resourceId: "i-1", resourceType: "EC2 instance" });
    assert.deepEqual(r({ Description: "ELB app/web/abc123" }), { resourceId: "app/web/abc123", resourceType: "Application Load Balancer" });
    assert.deepEqual(r({ Description: "ELB net/nlb/abc" }), { resourceId: "net/nlb/abc", resourceType: "Network Load Balancer" });
    assert.deepEqual(r({ Description: "ELB classic-lb" }), { resourceId: "classic-lb", resourceType: "Classic Load Balancer" });
    assert.deepEqual(r({ InterfaceType: "vpc_endpoint", Description: "VPC Endpoint Interface vpce-0abc" }), { resourceId: "vpce-0abc", resourceType: "Interface VPC endpoint" });
    assert.deepEqual(r({ Description: "AWS Lambda VPC ENI-my-fn-1b2c3d4e-0000-1111-2222-333344445555" }), { resourceId: "lambda:my-fn", resourceType: "Lambda function" });
    assert.equal(r({ Description: "RDSNetworkInterface" }).resourceType, "RDS instance");
    assert.equal(r({ InterfaceType: "transit_gateway" }).resourceType, "Transit Gateway attachment");
    assert.equal(r({}).resourceType, "Network interface");
  });
  it("loads a Region with pagination, prefix lists and gateway endpoints; denied calls become warnings", async () => {
    const calls: string[] = [];
    let eniPage = 0;
    const ec2: Ec2Factory = () => ({
      async send(cmd: { constructor: { name: string }; input: Record<string, unknown> }) {
        calls.push(cmd.constructor.name);
        if (cmd instanceof DescribeNatGatewaysCommand) return { NatGateways: [{ NatGatewayId: "nat-1", VpcId: "vpc-1", SubnetId: "subnet-a", State: "available", NatGatewayAddresses: [{ NetworkInterfaceId: "eni-nat" }] }] };
        if (cmd instanceof DescribeSubnetsCommand) return { Subnets: [{ SubnetId: "subnet-a", VpcId: "vpc-1", AvailabilityZone: "eu-west-2a", CidrBlock: "10.0.0.0/24" }] };
        if (cmd instanceof DescribeNetworkInterfacesCommand) {
          eniPage += 1;
          return eniPage === 1
            ? { NetworkInterfaces: [{ NetworkInterfaceId: "eni-nat", SubnetId: "subnet-a", VpcId: "vpc-1", AvailabilityZone: "eu-west-2a", PrivateIpAddress: "10.0.0.5", InterfaceType: "nat_gateway" }], NextToken: "p2" }
            : { NetworkInterfaces: [{ NetworkInterfaceId: "eni-i", SubnetId: "subnet-a", VpcId: "vpc-1", AvailabilityZone: "eu-west-2a", PrivateIpAddress: "10.0.0.9", Association: { PublicIp: "3.8.1.1" }, Attachment: { InstanceId: "i-9" } }] };
        }
        if (cmd instanceof DescribeRouteTablesCommand) return { RouteTables: [{ RouteTableId: "rtb-1", VpcId: "vpc-1", Associations: [{ Main: true }], Routes: [{ DestinationCidrBlock: "0.0.0.0/0", NatGatewayId: "nat-1", State: "active" }] }] };
        if (cmd instanceof DescribeVpcEndpointsCommand) return { VpcEndpoints: [{ VpcEndpointId: "vpce-1", VpcId: "vpc-1", ServiceName: "com.amazonaws.eu-west-2.dynamodb", State: "available", VpcEndpointType: "Gateway", RouteTableIds: ["rtb-1"] }] };
        if (cmd instanceof DescribeManagedPrefixListsCommand) return { PrefixLists: [{ PrefixListId: "pl-s3", PrefixListName: "com.amazonaws.eu-west-2.s3", OwnerId: "AWS" }, { PrefixListId: "pl-own", PrefixListName: "com.amazonaws.eu-west-2.s3", OwnerId: "111122223333" }] };
        if (cmd instanceof GetManagedPrefixListEntriesCommand) return { Entries: [{ Cidr: "52.95.148.0/23" }] };
        if (cmd instanceof DescribeFlowLogsCommand) throw Object.assign(new Error("not authorized"), { name: "UnauthorizedOperation" });
        throw new Error(`unexpected ${cmd.constructor.name}`);
      },
    });
    const topo = emptyTopology([R]);
    await loadRegion(topo, R, undefined, ec2);
    assert.equal(topo.enis.size, 2);
    assert.equal(topo.enis.get("eni-nat")!.resourceType, "NAT gateway");
    assert.equal(topo.ipIndex.get("3.8.1.1")!.resourceId, "i-9");
    assert.equal(topo.nats.get("nat-1")!.az, "eu-west-2a");
    assert.equal(topo.routeTables[0].defaultRoute.kind, "nat");
    assert.equal(topo.gatewayEndpoints[0].service, "dynamodb");
    assert.equal(topo.prefixLists.get(R)!.s3.length, 1, "customer-owned lists with the same name are ignored");
    assert.match(topo.warnings.join(" "), /ec2:DescribeFlowLogs denied/);
    assert.ok(calls.every((c) => /^(Describe|Get)/.test(c)), "read-only calls only");
    assert.deepEqual([...TOPOLOGY_ACTIONS].every((a) => /^ec2:(Describe|Get)/.test(a)), true);
  });
});

describe("network flow: classification (AWS data-transfer pricing rules)", () => {
  const t = fixtureTopology();
  const one = (r: FlowAggregate, topo: Topology = t) => {
    const c = classifyFlow(r, topo);
    assert.ok(!("skip" in c), JSON.stringify(c));
    return c.charges.map((x) => [x.direction, x.peerKey]);
  };
  it("same AZ is free, across AZs is billed, ALB ↔ target across AZs is free", () => {
    assert.deepEqual(one(row("eni-0apiA", "10.20.10.10", "10.20.10.50", 1, "egress")), [["intra-az", "eni-0db"]]);
    assert.deepEqual(one(row("eni-0apiB", "10.20.11.10", "10.20.10.50", 1, "egress")), [["inter-az", "eni-0db"]]);
    assert.deepEqual(one(row("eni-0apiB", "10.20.0.20", "10.20.11.10", 1, "ingress")), [["lb-exempt", "app/web/50dc6c495c0c9188"]]);
  });
  it("private subnet → internet: NAT processing, inter-AZ to a NAT in another AZ, internet egress on outbound only", () => {
    assert.deepEqual(one(row("eni-0apiB", "10.20.11.10", "34.1.1.1", 1, "egress")), [["nat", "internet"], ["inter-az", "nat-0shared"], ["internet", "internet"]]);
    assert.deepEqual(one(row("eni-0apiB", "34.1.1.1", "10.20.11.10", 1, "ingress")), [["nat", "internet"], ["inter-az", "nat-0shared"]]);
    assert.deepEqual(one(row("eni-0apiA", "10.20.10.10", "34.1.1.1", 1, "egress")), [["nat", "internet"], ["internet", "internet"]], "same-AZ NAT: no inter-AZ charge");
  });
  it("same-Region S3 via NAT pays NAT processing only (prefix-list match), and nothing once a gateway endpoint is routed", () => {
    const c = classifyFlow(row("eni-0apiA", "52.95.148.20", "10.20.10.10", 1, "ingress"), t);
    assert.ok(!("skip" in c));
    assert.deepEqual(c.charges.map((x) => [x.direction, x.service]), [["nat", "s3"]]);
    const withEp = fixtureTopology();
    withEp.gatewayEndpoints.push({ id: "vpce-s3", region: R, vpcId: "vpc-0demo", service: "s3", routeTableIds: ["rtb-0private"] });
    assert.deepEqual(one(row("eni-0apiA", "52.95.148.20", "10.20.10.10", 1, "ingress"), withEp), [["gateway-endpoint", "s3"]]);
  });
  it("public subnet with a public IP: internet egress via IGW, inbound free, S3 free", () => {
    assert.deepEqual(one(row("eni-0bastion", "10.20.1.30", "81.2.69.160", 1, "egress")), [["internet", "internet"]]);
    assert.deepEqual(one(row("eni-0bastion", "81.2.69.160", "10.20.1.30", 1, "ingress")), [["inbound", "internet"]]);
    assert.deepEqual(one(row("eni-0bastion", "10.20.1.30", "52.95.148.1", 1, "egress")), [["aws-same-region", "s3"]]);
  });
  it("cross-Region: egress billed, ingress free; unknown private peers are unclassified", () => {
    const topo = fixtureTopology();
    topo.subnets.set("subnet-use1", { id: "subnet-use1", region: "us-east-1", vpcId: "vpc-use1", az: "us-east-1a", cidr: parseCidr("10.30.0.0/16"), cidrText: "10.30.0.0/16" });
    assert.deepEqual(one(row("eni-0apiA", "10.20.10.10", "10.30.4.4", 1, "egress"), topo), [["cross-region", "us-east-1"]]);
    assert.deepEqual(one(row("eni-0apiA", "10.30.4.4", "10.20.10.10", 1, "ingress"), topo), [["inbound", "us-east-1"]]);
    assert.deepEqual(one(row("eni-0apiA", "10.20.10.10", "192.168.7.7", 1, "egress")), [["other", "private-unknown"]]);
  });
  it("v2 records (no flow-direction) infer direction from the ENI's own addresses", () => {
    assert.deepEqual(one(row("eni-0apiB", "10.20.11.10", "10.20.10.50", 1)), [["inter-az", "eni-0db"]]);
    assert.deepEqual(one(row("eni-0apiB", "10.20.10.50", "10.20.11.10", 1)), [["inter-az", "eni-0db"]]);
    assert.deepEqual(one(row("eni-0apiB", "10.20.10.50", "10.20.10.10", 1)), [["other", "forwarded"]]);
  });
  it("NAT gateway ENI rows and unknown ENIs are skipped (no double counting, no guessing)", () => {
    assert.deepEqual(classifyFlow(row("eni-0nat", "10.20.0.5", "34.1.1.1", 1, "egress"), t), { skip: "nat-eni" });
    assert.deepEqual(classifyFlow(row("eni-0nope", "10.20.0.9", "34.1.1.1", 1, "egress"), t), { skip: "unknown-eni" });
  });
});

describe("network flow: attribution reconciles to the bill", () => {
  it("prices observed GB at the billed rate; attributed + unattributed = billed; buckets sum to the attribution", () => {
    const r = fixtureNetworkFlowReport("GBP", new Date("2026-11-11T03:00:00Z"));
    for (const d of r.directions) {
      near(d.attributedCost + d.unattributedCost, d.billedCost);
      assert.ok(d.attributedCost <= d.billedCost + 1e-9);
    }
    const eniTotal = r.byEni.reduce((s, b) => s + b.totalCost, 0);
    near(eniTotal, r.totals.attributedCost, 0.05);
    const vpcTotal = r.byVpc.reduce((s, b) => s + b.totalCost, 0);
    near(vpcTotal, r.totals.attributedCost, 0.05);
    const nat = r.directions.find((d) => d.direction === "nat")!;
    assert.equal(nat.ratePerGb, 0.0393);
    // 1640 + 1125 (S3) + 900 (internet) GB through the NAT, on source ENIs only.
    near(nat.observedGb, 3665, 0.01);
    near(nat.attributedCost, 3665 * 0.0393, 0.02);
    assert.equal(r.currency, "GBP");
    assert.equal(r.flow.skippedNatRows, 1);
    assert.equal(r.flow.unknownInterfaces, 1);
    assert.equal(r.coverage.find((c) => c.vpcId === "vpc-0sandbox")?.hasFlowLog, false);
    assert.equal(r.billOutsideVpc.find((l) => l.service === "AmazonS3")?.usageType, "EUW2-DataTransfer-Out-Bytes");
    assert.equal(r.topTalkers[0].direction, "nat");
  });
  it("scales observed traffic down when flow logs see more than the bill (never over-attributes)", () => {
    const r = attribute({ flow: flow([row("eni-0apiB", "10.20.11.10", "10.20.10.50", 200, "egress")]), bill: bill([line("inter-az", "EUW2-DataTransfer-Regional-Bytes", 100, 0.01)]), topo: fixtureTopology(), window: W, source: "athena", accountId: "123456789012" });
    const d = r.directions[0];
    assert.equal(d.scaled, true);
    assert.equal(d.attributedCost, 1);
    assert.equal(d.unattributedCost, 0);
  });
  it("traffic with no matching bill line is priced at 0 with a warning", () => {
    const r = attribute({ flow: flow([row("eni-0bastion", "10.20.1.30", "81.2.69.160", 5, "egress")]), bill: bill([]), topo: fixtureTopology(), window: W, source: "s3", accountId: "123456789012" });
    assert.equal(r.totals.attributedCost, 0);
    assert.match(r.warnings.join(" "), /no matching charge/);
  });
  it("charges in an unscanned Region stay unattributed and are flagged", () => {
    const r = attribute({ flow: flow([]), bill: bill([line("nat", "USE2-NatGateway-Bytes", 10, 0.045, "AmazonEC2", "us-east-2")]), topo: fixtureTopology(), window: W, source: "s3", accountId: "123456789012" });
    assert.equal(r.totals.unattributedCost, 0.45);
    assert.match(r.warnings.join(" "), /us-east-2: nat charges .* not scanned/);
  });
});

describe("network flow: opportunities", () => {
  it("S3 through a NAT → gateway endpoint, saving = NAT processing + inter-AZ hop for those bytes, monthly", () => {
    const r = fixtureNetworkFlowReport("GBP", new Date("2026-11-11T03:00:00Z"));
    const o = r.opportunities.find((x) => x.id === "netflow-gwe-eu-west-2-vpc-0demo-s3")!;
    assert.ok(o, JSON.stringify(r.opportunities.map((x) => x.id)));
    const monthly = 365 / 12 / 14;
    const expected = ((1640 + 1125) * 0.0393 + 1125 * 0.0079) * monthly;
    near(o.economics.estimatedMonthlySaving, expected, 0.02);
    near(o.economics.estimatedAnnualSaving, o.economics.estimatedMonthlySaving * 12, 0.15);
    assert.equal(o.analysis.category, "architecture");
    assert.equal(o.analysis.confidence, 0.85);
    assert.equal(o.analysis.risk, "low");
    assert.equal(o.analysis.effort, "minutes");
    assert.equal(o.economics.currency, "GBP");
    assert.match(o.recommendation.implementation ?? "", /--vpc-endpoint-type Gateway --service-name com\.amazonaws\.eu-west-2\.s3 --route-table-ids rtb-0private/);
    assert.match(o.recommendation.implementation ?? "", /never makes this change/);
  });
  it("no endpoint recommendation once the route table has an S3 gateway endpoint", () => {
    const topo = fixtureTopology();
    topo.gatewayEndpoints.push({ id: "vpce-s3", region: R, vpcId: "vpc-0demo", service: "s3", routeTableIds: ["rtb-0private"] });
    const b = fixtureBill();
    const r = attribute({ flow: flow(fixtureFlows()), bill: bill(b.lines), topo, window: W, source: "athena", accountId: "123456789012", natHourRate: natHourRates(b.natHours) });
    assert.ok(!r.opportunities.some((o) => o.id.startsWith("netflow-gwe-")));
  });
  it("NAT per AZ only when the inter-AZ saving beats an extra NAT gateway at the billed hourly rate", () => {
    const flows = [row("eni-0apiB", "10.20.11.10", "34.1.1.1", 6000, "egress"), row("eni-0apiB", "34.1.1.1", "10.20.11.10", 6000, "ingress")];
    const lines = [line("inter-az", "EUW2-DataTransfer-Regional-Bytes", 12000, 0.0079), line("nat", "EUW2-NatGateway-Bytes", 12000, 0.0393), line("internet", "EUW2-DataTransfer-Out-Bytes", 6000, 0.07)];
    const cheapNat = attribute({ flow: flow(flows), bill: bill(lines), topo: fixtureTopology(), window: W, source: "athena", accountId: "123456789012", natHourRate: new Map([[R, 0.0393]]) });
    const o = cheapNat.opportunities.find((x) => x.id.startsWith("netflow-nat-az-"))!;
    assert.ok(o);
    near(o.economics.estimatedMonthlySaving, 12000 * 0.0079 * (365 / 12 / 14) - 0.0393 * 730, 0.02);
    assert.equal(o.analysis.risk, "medium");
    const noRate = attribute({ flow: flow(flows), bill: bill(lines), topo: fixtureTopology(), window: W, source: "athena", accountId: "123456789012" });
    assert.ok(!noRate.opportunities.some((x) => x.id.startsWith("netflow-nat-az-")), "unpriced trade-off → no recommendation");
    const pricey = attribute({ flow: flow(flows), bill: bill(lines), topo: fixtureTopology(), window: W, source: "athena", accountId: "123456789012", natHourRate: new Map([[R, 1]]) });
    assert.ok(!pricey.opportunities.some((x) => x.id.startsWith("netflow-nat-az-")));
  });
  it("inter-AZ chatter is raised only above the threshold, never for exempt (ALB) pairs", () => {
    const big = [row("eni-0apiB", "10.20.11.10", "10.20.10.50", 3000, "egress"), row("eni-0db", "10.20.11.10", "10.20.10.50", 3000, "ingress")];
    const lines = [line("inter-az", "EUW2-DataTransfer-Regional-Bytes", 6000, 0.0079)];
    const r = attribute({ flow: flow(big), bill: bill(lines), topo: fixtureTopology(), window: W, source: "athena", accountId: "123456789012" });
    const o = r.opportunities.find((x) => x.id.startsWith("netflow-xaz-"))!;
    assert.ok(o);
    near(o.economics.estimatedMonthlySaving, 6000 * 0.0079 * (365 / 12 / 14), 0.02);
    assert.equal(o.analysis.confidence, 0.5);
    const small = attribute({ flow: flow([row("eni-0apiB", "10.20.11.10", "10.20.10.50", 10, "egress")]), bill: bill([line("inter-az", "EUW2-DataTransfer-Regional-Bytes", 10, 0.0079)]), topo: fixtureTopology(), window: W, source: "athena", accountId: "123456789012" });
    assert.ok(MIN_CHATTER_SAVING > 0 && !small.opportunities.length);
    const alb = attribute({ flow: flow([row("eni-0apiB", "10.20.0.20", "10.20.11.10", 9000, "ingress")]), bill: bill(lines), topo: fixtureTopology(), window: W, source: "athena", accountId: "123456789012" });
    assert.ok(!alb.opportunities.length);
  });
});

describe("network flow: bill readers", () => {
  it("CUR query binds every value as a parameter and filters to transfer + NAT hours", () => {
    const q = buildCurTransferQuery({ database: "sightline_cur", table: "cur_data" }, { start: "2026-10-27", end: "2026-11-10" });
    assert.match(q.sql, /billing_period IN \(\?, \?\)/);
    assert.match(q.sql, /LIKE '%Bytes%'/);
    assert.deepEqual(q.parameters, ["'2026-10'", "'2026-11'", "'2026-10-27 00:00:00'", "'2026-11-10 00:00:00'"]);
    assert.throws(() => buildCurTransferQuery({ database: "x;y", table: "t" }, W));
  });
  it("CUR rows through a stubbed Athena", async () => {
    const athena = {
      async send(cmd: unknown) {
        if (cmd instanceof StartQueryExecutionCommand) return { QueryExecutionId: "q1" };
        if (cmd instanceof GetQueryExecutionCommand) return { QueryExecution: { Status: { State: "SUCCEEDED" }, Statistics: { DataScannedInBytes: 1234 } } };
        if (cmd instanceof GetQueryResultsCommand)
          return {
            ResultSet: {
              ResultSetMetadata: { ColumnInfo: ["service", "usage_type", "region", "usage", "cost", "currency"].map((Name) => ({ Name })) },
              Rows: [
                { Data: ["service", "usage_type", "region", "usage", "cost", "currency"].map((VarCharValue) => ({ VarCharValue })) },
                { Data: ["AmazonEC2", "EUW2-NatGateway-Bytes", "eu-west-2", "100", "3.93", "GBP"].map((VarCharValue) => ({ VarCharValue })) },
                { Data: ["AmazonEC2", "EUW2-NatGateway-Hours", "eu-west-2", "336", "13.2", "GBP"].map((VarCharValue) => ({ VarCharValue })) },
              ],
            },
          };
        throw new Error("unexpected");
      },
    };
    const r = await fetchCurTransfer({ database: "sightline_cur", table: "cur_data", workgroup: "wg", region: "us-east-1" }, W, { athena, sleep: noSleep });
    assert.equal(r.summary.source, "cur");
    assert.equal(r.summary.currency, "GBP");
    assert.deepEqual(r.summary.lines.map((l) => l.category), ["nat"]);
    near(natHourRates(r.raw).get(R)!, 13.2 / 336, 1e-9);
  });
  it("Cost Explorer: paginated SERVICE × USAGE_TYPE, months merged, non-transfer rows dropped", async () => {
    const sent: GetCostAndUsageCommand[] = [];
    const ce = {
      async send(cmd: GetCostAndUsageCommand) {
        sent.push(cmd);
        const m = (cost: string, usage: string) => ({ UnblendedCost: { Amount: cost, Unit: "GBP" }, UsageQuantity: { Amount: usage, Unit: "GB" } });
        if (!cmd.input.NextPageToken)
          return { ResultsByTime: [{ Groups: [{ Keys: ["EC2 - Other", "EUW2-DataTransfer-Regional-Bytes"], Metrics: m("1", "100") }, { Keys: ["Amazon Elastic Compute Cloud - Compute", "EUW2-BoxUsage:m5.large"], Metrics: m("50", "100") }] }], NextPageToken: "n" };
        return { ResultsByTime: [{ Groups: [{ Keys: ["EC2 - Other", "EUW2-DataTransfer-Regional-Bytes"], Metrics: m("0.5", "50") }] }] };
      },
    };
    const r = await fetchCeTransfer(W, { ce });
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0].input.GroupBy?.map((g) => g.Key), ["SERVICE", "USAGE_TYPE"]);
    assert.deepEqual(sent[0].input.Metrics, ["UnblendedCost", "UsageQuantity"]);
    assert.equal(r.summary.lines.length, 1);
    assert.equal(r.summary.lines[0].cost, 1.5);
    assert.equal(r.summary.lines[0].usageGb, 150);
    assert.equal(r.summary.currency, "GBP");
  });
  it("toBillLines keeps NAT hours in raw only", () => {
    const { lines, raw } = toBillLines([{ service: "AmazonEC2", usageType: "EUW2-NatGateway-Hours", usage: 10, cost: 0.5 }]);
    assert.equal(lines.length, 0);
    assert.equal(raw[0].region, R);
  });
});

describe("network flow: flow log readers", () => {
  const ATHENA: Extract<NetworkFlowConfig, { source: "athena" }> = { source: "athena", database: "flow_db", table: "vpc_flow_logs", workgroup: "wg", region: R, partition: "ymd" };
  it("Athena SQL uses only known columns, binds the window, prunes partitions and refuses unbounded scans", () => {
    const cols = ["version", "interface_id", "srcaddr", "dstaddr", "bytes", "start", "action", "log_status", "flow_direction", "pkt_dst_aws_service", "year", "month", "day"];
    const { query, groupCols } = buildFlowAggregateQuery(ATHENA, cols, W);
    assert.deepEqual(groupCols, ["interface_id", "srcaddr", "dstaddr", "flow_direction", "pkt_dst_aws_service"]);
    assert.match(query.sql, /"action" = 'ACCEPT'/);
    assert.match(query.sql, /concat\("year", '-', "month", '-', "day"\) >= \?/);
    assert.match(query.sql, /LIMIT 20000/);
    assert.deepEqual(query.parameters, [`'${Date.parse("2026-10-27T00:00:00Z") / 1000}'`, `'${Date.parse("2026-11-10T00:00:00Z") / 1000}'`, "'2026-10-27'", "'2026-11-10'"]);
    assert.doesNotMatch(query.sql, /2026-10-27/);
    assert.throws(() => buildFlowAggregateQuery({ ...ATHENA, partition: "none" }, ["interface_id", "srcaddr", "dstaddr", "bytes"], W), /unbounded/);
    assert.throws(() => buildFlowAggregateQuery({ ...ATHENA, partition: "dt-dash" }, cols, W), /needs columns/);
    assert.throws(() => buildFlowAggregateQuery(ATHENA, ["srcaddr", "dstaddr", "bytes"], W), /interface_id/);
    assert.equal(buildFlowColumnsQuery(ATHENA).sql, 'SELECT * FROM "flow_db"."vpc_flow_logs" LIMIT 0');
    const slash = buildFlowAggregateQuery({ ...ATHENA, partition: "day-slash" }, [...cols], W);
    assert.ok(slash.query.parameters.includes("'2026/10/27'"));
  });
  it("Athena reader: schema probe then aggregation through a stubbed client", async () => {
    const sql: string[] = [];
    let n = 0;
    const athena = {
      async send(cmd: unknown) {
        if (cmd instanceof StartQueryExecutionCommand) {
          sql.push(cmd.input.QueryString!);
          return { QueryExecutionId: `q${++n}` };
        }
        if (cmd instanceof GetQueryExecutionCommand) return { QueryExecution: { Status: { State: "SUCCEEDED" }, Statistics: { DataScannedInBytes: 10 } } };
        if (cmd instanceof GetQueryResultsCommand) {
          if (cmd.input.QueryExecutionId === "q1") {
            const cols = ["interface_id", "srcaddr", "dstaddr", "bytes", "start", "flow_direction"];
            return { ResultSet: { ResultSetMetadata: { ColumnInfo: cols.map((Name) => ({ Name })) }, Rows: [{ Data: cols.map((VarCharValue) => ({ VarCharValue })) }] } };
          }
          const cols = ["interface_id", "srcaddr", "dstaddr", "flow_direction", "total_bytes"];
          return { ResultSet: { ResultSetMetadata: { ColumnInfo: cols.map((Name) => ({ Name })) }, Rows: [{ Data: cols.map((VarCharValue) => ({ VarCharValue })) }, { Data: ["eni-1", "10.0.0.1", "10.0.1.1", "egress", "2048"].map((VarCharValue) => ({ VarCharValue })) }] } };
        }
        throw new Error("unexpected");
      },
    };
    const r = await readAthenaFlows({ ...ATHENA, partition: "none" }, W, { athena, sleep: noSleep });
    assert.equal(sql.length, 2);
    assert.match(sql[0], /LIMIT 0/);
    assert.deepEqual(r.rows, [{ interfaceId: "eni-1", srcaddr: "10.0.0.1", dstaddr: "10.0.1.1", flowDirection: "egress", bytes: 2048 }]);
    assert.equal(r.bytesScanned, 20);
    assert.equal(r.truncated, false);
  });
  it("Logs Insights query: parse with prefixed names, accepted OK records, stats by the available fields", () => {
    const { query, groupFields } = buildInsightsQuery(parseLogFormat(DEFAULT_LOG_FORMAT));
    assert.match(query, /^parse @message "(\* ){13}\*" as fl_version, fl_account_id, fl_interface_id/);
    assert.match(query, /\| filter fl_action = "ACCEPT" and fl_log_status = "OK"/);
    assert.match(query, /\| stats sum\(fl_bytes\) as total_bytes by fl_interface_id, fl_srcaddr, fl_dstaddr\n/);
    assert.deepEqual(groupFields, ["interface_id", "srcaddr", "dstaddr"]);
  });
  it("Logs Insights reader: one query per log format, results merged, failures surfaced, truncation flagged", async () => {
    const topo = emptyTopology([R]);
    topo.flowLogs.push({ id: "fl-1", region: R, resourceId: "vpc-1", destinationType: "cloud-watch-logs", logGroupName: "/vpc/a", logFormat: "${interface-id} ${srcaddr} ${dstaddr} ${bytes} ${flow-direction}" });
    const started: { logGroupNames: string[]; queryString: string; startTime: number; endTime: number }[] = [];
    const logs = {
      async startQuery(i: { logGroupNames: string[]; queryString: string; startTime: number; endTime: number }) {
        started.push(i);
        return `q${started.length}`;
      },
      async getQueryResults(id: string) {
        const cell = (field: string, value: string) => ({ field, value });
        if (id === "q1") return { status: "Complete", results: [[cell("fl_interface_id", "eni-1"), cell("fl_srcaddr", "10.0.0.1"), cell("fl_dstaddr", "10.0.0.2"), cell("fl_flow_direction", "egress"), cell("total_bytes", "100")]] };
        return { status: "Complete", results: Array.from({ length: LOGS_INSIGHTS_ROW_LIMIT }, (_, k) => [cell("fl_interface_id", "eni-2"), cell("fl_srcaddr", `10.0.0.${k % 250}`), cell("fl_dstaddr", "10.0.9.9"), cell("total_bytes", "1")]) };
      },
      async stopQuery() {},
    };
    const r = await readInsightsFlows({ source: "logs-insights", region: R, logGroups: ["/vpc/a", "/vpc/b"] }, W, topo, { logs, sleep: noSleep });
    assert.equal(started.length, 2);
    assert.deepEqual(started.map((s) => s.logGroupNames), [["/vpc/a"], ["/vpc/b"]]);
    assert.equal(started[0].startTime, Date.parse("2026-10-27T00:00:00Z") / 1000);
    assert.equal(r.rows.find((x) => x.interfaceId === "eni-1")?.bytes, 100);
    assert.equal(r.truncated, true);
    assert.match(r.warnings.join(" "), /assuming the default format/);
    const failing = { ...logs, getQueryResults: async () => ({ status: "Failed", results: [] }) };
    await assert.rejects(readInsightsFlows({ source: "logs-insights", region: R, logGroups: ["/vpc/a"] }, W, topo, { logs: failing, sleep: noSleep }), /query failed/);
  });
  it("S3 reader: day prefixes (plain and Hive), header-driven parsing, gzip, caps and Parquet skipped", async () => {
    const cfg: Extract<NetworkFlowConfig, { source: "s3" }> = { source: "s3", region: R, bucket: "flow-bucket", prefix: "vpc", hive: false };
    assert.equal(s3DayPrefix(cfg, "123456789012", R, "2026-11-09"), "vpc/AWSLogs/123456789012/vpcflowlogs/eu-west-2/2026/11/09/");
    assert.equal(s3DayPrefix({ ...cfg, hive: true, prefix: "" }, "123456789012", R, "2026-11-09"), "AWSLogs/aws-account-id=123456789012/aws-service=vpcflowlogs/aws-region=eu-west-2/year=2026/month=11/day=09/");
    const startSec = Date.parse("2026-11-09T10:00:00Z") / 1000;
    const text = ["version interface-id srcaddr dstaddr bytes start action log-status", `2 eni-1 10.0.0.1 10.0.1.1 500 ${startSec} ACCEPT OK`, `2 eni-1 10.0.0.1 10.0.1.1 700 ${startSec} ACCEPT OK`, `2 eni-1 10.0.0.1 10.0.1.1 900 ${startSec} REJECT OK`].join("\n");
    const prefixes: string[] = [];
    const s3 = () => ({
      async send(cmd: unknown) {
        if (cmd instanceof ListObjectsV2Command) {
          prefixes.push(cmd.input.Prefix!);
          return cmd.input.Prefix!.endsWith("2026/11/09/") ? { Contents: [{ Key: `${cmd.input.Prefix}a.log.gz`, Size: 100 }, { Key: `${cmd.input.Prefix}b.parquet`, Size: 10 }, { Key: `${cmd.input.Prefix}c.log.gz`, Size: 10 }] } : { Contents: [] };
        }
        if (cmd instanceof GetObjectCommand) return { Body: gzipSync(Buffer.from(text)) };
        throw new Error("unexpected");
      },
    });
    const topo = emptyTopology([R]);
    const r = await readS3Flows(cfg, { start: "2026-11-08", end: "2026-11-10" }, topo, { accountId: "123456789012", s3, maxObjects: 1 });
    assert.deepEqual(prefixes, ["vpc/AWSLogs/123456789012/vpcflowlogs/eu-west-2/2026/11/08/", "vpc/AWSLogs/123456789012/vpcflowlogs/eu-west-2/2026/11/09/"]);
    assert.equal(r.objectsRead, 1);
    assert.equal(r.rows[0].bytes, 1200, "REJECT skipped");
    assert.equal(r.truncated, true);
    assert.match(r.warnings.join(" "), /Parquet/);
    await assert.rejects(readS3Flows(cfg, W, topo, { accountId: "", s3 }), /account id/);
  });
});

describe("network flow: service", () => {
  it("window ends yesterday (UTC), clamped to 1–31 days", () => {
    assert.deepEqual(networkFlowWindow(14, new Date("2026-11-11T02:00:00Z")), { start: "2026-10-27", end: "2026-11-10" });
    assert.equal(networkFlowWindow(99, new Date("2026-11-11T02:00:00Z")).start, "2026-10-10");
  });
  it("refuses to run without a flow log source", async () => {
    await assert.rejects(buildNetworkFlowReport({ regions: [R] }), NetworkFlowNotConfigured);
  });
  it("end to end on stubs: S3 flow logs + CE bill fallback after a CUR failure + currency warning", async () => {
    const t = fixtureTopology();
    const ec2: Ec2Factory = () => ({
      async send(cmd: unknown) {
        if (cmd instanceof DescribeSubnetsCommand) return { Subnets: [...t.subnets.values()].map((s) => ({ SubnetId: s.id, VpcId: s.vpcId, AvailabilityZone: s.az, CidrBlock: s.cidrText })) };
        if (cmd instanceof DescribeNetworkInterfacesCommand) return { NetworkInterfaces: [...t.enis.values()].map((e) => ({ NetworkInterfaceId: e.id, SubnetId: e.subnetId, VpcId: e.vpcId, AvailabilityZone: e.az, PrivateIpAddress: e.privateIps[0], ...(e.publicIps[0] ? { Association: { PublicIp: e.publicIps[0] } } : {}), ...(e.resourceType === "EC2 instance" ? { Attachment: { InstanceId: e.resourceId } } : {}), ...(e.resourceType === "NAT gateway" ? { InterfaceType: "nat_gateway" } : {}) })) };
        if (cmd instanceof DescribeNatGatewaysCommand) return { NatGateways: [{ NatGatewayId: "nat-0shared", VpcId: "vpc-0demo", SubnetId: "subnet-0pubA", State: "available", NatGatewayAddresses: [{ NetworkInterfaceId: "eni-0nat" }] }] };
        if (cmd instanceof DescribeRouteTablesCommand) return { RouteTables: t.routeTables.map((rt) => ({ RouteTableId: rt.id, VpcId: rt.vpcId, Associations: [...(rt.main ? [{ Main: true }] : []), ...rt.subnetIds.map((SubnetId) => ({ SubnetId }))], Routes: [{ DestinationCidrBlock: "0.0.0.0/0", State: "active", ...(rt.defaultRoute.kind === "nat" ? { NatGatewayId: rt.defaultRoute.id } : { GatewayId: rt.defaultRoute.id }) }] })) };
        if (cmd instanceof DescribeVpcEndpointsCommand) return { VpcEndpoints: [] };
        if (cmd instanceof DescribeManagedPrefixListsCommand) return { PrefixLists: [{ PrefixListId: "pl-s3", PrefixListName: `com.amazonaws.${R}.s3`, OwnerId: "AWS" }] };
        if (cmd instanceof GetManagedPrefixListEntriesCommand) return { Entries: [{ Cidr: "52.95.148.0/23" }] };
        if (cmd instanceof DescribeFlowLogsCommand) return { FlowLogs: [{ FlowLogId: "fl-1", ResourceId: "vpc-0demo", LogDestinationType: "s3", LogDestination: "arn:aws:s3:::flow-bucket", LogFormat: "${version} ${interface-id} ${srcaddr} ${dstaddr} ${bytes} ${flow-direction}", FlowLogStatus: "ACTIVE" }] };
        throw new Error(`unexpected ${String(cmd)}`);
      },
    });
    const lines = [`5 eni-0apiA 52.95.148.20 10.20.10.10 ${400 * GB} ingress`, `5 eni-0apiB 10.20.11.10 10.20.10.50 ${100 * GB} egress`].join("\n");
    const s3 = () => ({
      async send(cmd: unknown) {
        if (cmd instanceof ListObjectsV2Command) return cmd.input.Prefix!.includes("2026/11/09") ? { Contents: [{ Key: `${cmd.input.Prefix}x.log.gz`, Size: 1 }] } : { Contents: [] };
        if (cmd instanceof GetObjectCommand) return { Body: gzipSync(Buffer.from(lines)) };
        throw new Error("unexpected");
      },
    });
    const athena = { async send() { throw new Error("workgroup not found"); } };
    const ce = {
      async send() {
        const m = (cost: string, usage: string) => ({ UnblendedCost: { Amount: cost, Unit: "USD" }, UsageQuantity: { Amount: usage, Unit: "GB" } });
        return { ResultsByTime: [{ Groups: [{ Keys: ["EC2 - Other", "EUW2-NatGateway-Bytes"], Metrics: m("20", "400") }, { Keys: ["EC2 - Other", "EUW2-DataTransfer-Regional-Bytes"], Metrics: m("2", "200") }] }] };
      },
    };
    const prev = process.env.SIGHTLINE_CURRENCY;
    process.env.SIGHTLINE_CURRENCY = "GBP";
    try {
      const r = await buildNetworkFlowReport({
        config: { source: "s3", region: R, bucket: "flow-bucket", prefix: "", hive: false },
        cur: { database: "sightline_cur", table: "cur_data", workgroup: "wg", region: "us-east-1" },
        regions: [R],
        accountId: "123456789012",
        days: 14,
        now: new Date("2026-11-11T02:00:00Z"),
        deps: { ec2, s3, athena, ce, sleep: noSleep },
      });
      assert.equal(r.billSource, "cost-explorer");
      assert.equal(r.currency, "USD");
      assert.match(r.warnings.join(" "), /CUR query failed/);
      assert.match(r.warnings.join(" "), /doesn't convert currencies/);
      assert.equal(r.directions.find((d) => d.direction === "nat")?.attributedCost, 20);
      assert.equal(r.directions.find((d) => d.direction === "inter-az")?.attributedCost, 1);
      assert.equal(r.byResource[0].key, "i-0api-a");
      assert.ok(r.opportunities.some((o) => o.id === "netflow-gwe-eu-west-2-vpc-0demo-s3"));
    } finally {
      if (prev === undefined) delete process.env.SIGHTLINE_CURRENCY;
      else process.env.SIGHTLINE_CURRENCY = prev;
    }
  });
  it("demo mode returns the fixture without AWS calls", async () => {
    clearNetworkFlowCache();
    const r = await getNetworkFlowReport({ demo: true, regions: [] });
    assert.equal(r.source, "fixture");
    assert.ok(r.opportunities.length >= 1);
  });
});

describe("network flow: Logs Insights client stays read-only", () => {
  it("signs StartQuery / GetQueryResults with the Logs JSON 1.1 targets", async () => {
    const targets: string[] = [];
    const fetcher = (async (_url: string, init: { headers: Record<string, string>; body: string }) => {
      targets.push(init.headers["x-amz-target"]);
      const body = targets.length === 1 ? { queryId: "abc" } : { status: "Complete", results: [] };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const api = logsApi(R, { accessKeyId: "AKIDEXAMPLENOTREAL", secretAccessKey: "not-a-real-secret" }, fetcher);
    assert.equal(await api.startQuery({ logGroupNames: ["/vpc/a"], startTime: 1, endTime: 2, queryString: "fields @message" }), "abc");
    assert.equal((await api.getQueryResults("abc")).status, "Complete");
    assert.deepEqual(targets, ["Logs_20140328.StartQuery", "Logs_20140328.GetQueryResults"]);
  });
});
