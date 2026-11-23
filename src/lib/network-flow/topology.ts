/**
 * Read-only VPC topology for flow-log classification: ENIs, subnets, route
 * tables, NAT gateways, gateway endpoints, the Region's S3 / DynamoDB
 * AWS-managed prefix lists, and which VPCs have flow logs (coverage).
 * Only ec2:Describe* / ec2:GetManagedPrefixListEntries; never writes.
 */
import {
  DescribeFlowLogsCommand,
  DescribeManagedPrefixListsCommand,
  DescribeNatGatewaysCommand,
  DescribeNetworkInterfacesCommand,
  DescribeRouteTablesCommand,
  DescribeSubnetsCommand,
  DescribeVpcEndpointsCommand,
  EC2Client,
  GetManagedPrefixListEntriesCommand,
  type NetworkInterface,
} from "@aws-sdk/client-ec2";
import { awsConfig } from "@/lib/aws/endpoint";
import { clientOpts, isAccessDenied } from "@/lib/scan-engine/aws-client";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { parseCidr, ipv4ToInt, cidrContains, type Cidr } from "./parse";

/** Every EC2 read the topology needs (documented in docs/network-flow-cost.md and the IAM templates). */
export const TOPOLOGY_ACTIONS = [
  "ec2:DescribeNetworkInterfaces",
  "ec2:DescribeSubnets",
  "ec2:DescribeRouteTables",
  "ec2:DescribeNatGateways",
  "ec2:DescribeVpcEndpoints",
  "ec2:DescribeFlowLogs",
  "ec2:DescribeManagedPrefixLists",
  "ec2:GetManagedPrefixListEntries",
] as const;

type Sender = { send: (cmd: any) => Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Ec2Factory = (region: string, credentials?: AwsCredentialProvider) => Sender;
export const defaultEc2: Ec2Factory = (r, c) => new EC2Client(awsConfig(clientOpts(r, c)));

export type RouteKind = "nat" | "igw" | "tgw" | "vgw" | "pcx" | "eni" | "local" | "other" | "none";

export interface EniInfo {
  id: string;
  region: string;
  az?: string;
  vpcId?: string;
  subnetId?: string;
  interfaceType: string;
  resourceId: string;
  resourceType: string;
  privateIps: string[];
  publicIps: string[];
}

export interface SubnetInfo {
  id: string;
  region: string;
  vpcId: string;
  az: string;
  cidr?: Cidr;
  cidrText: string;
}

export interface RouteTableInfo {
  id: string;
  region: string;
  vpcId: string;
  main: boolean;
  subnetIds: string[];
  defaultRoute: { kind: RouteKind; id?: string };
}

export interface NatInfo {
  id: string;
  region: string;
  vpcId?: string;
  subnetId?: string;
  az?: string;
  eniIds: string[];
}

export interface GatewayEndpointInfo {
  id: string;
  region: string;
  vpcId: string;
  service: "s3" | "dynamodb";
  routeTableIds: string[];
}

export interface FlowLogInfo {
  id: string;
  region: string;
  resourceId: string;
  destinationType: string;
  destination?: string;
  logGroupName?: string;
  logFormat?: string;
  status?: string;
}

export interface Topology {
  regions: string[];
  enis: Map<string, EniInfo>;
  /** Private and public IPs → ENI (IPv4 and IPv6). */
  ipIndex: Map<string, EniInfo>;
  subnets: Map<string, SubnetInfo>;
  routeTables: RouteTableInfo[];
  nats: Map<string, NatInfo>;
  gatewayEndpoints: GatewayEndpointInfo[];
  /** Region → AWS-managed prefix-list CIDRs for gateway-endpoint services. */
  prefixLists: Map<string, { s3: Cidr[]; dynamodb: Cidr[] }>;
  flowLogs: FlowLogInfo[];
  vpcs: Set<string>;
  warnings: string[];
}

async function paginate<T>(fetch: (token?: string) => Promise<{ items: T[]; next?: string }>, max = 200): Promise<T[]> {
  const out: T[] = [];
  let token: string | undefined;
  for (let i = 0; i < max; i++) {
    const page = await fetch(token);
    out.push(...page.items);
    token = page.next;
    if (!token) break;
  }
  return out;
}

/** Map an ENI to the resource that owns it (from attachment, type and AWS-set description). */
export function eniResource(e: Pick<NetworkInterface, "NetworkInterfaceId" | "InterfaceType" | "Description" | "Attachment">, natByEni: Map<string, string>): { resourceId: string; resourceType: string } {
  const id = e.NetworkInterfaceId ?? "";
  const d = e.Description ?? "";
  const t = e.InterfaceType ?? "interface";
  const nat = natByEni.get(id);
  if (nat || (t as string) === "nat_gateway") return { resourceId: nat ?? id, resourceType: "NAT gateway" };
  if (e.Attachment?.InstanceId) return { resourceId: e.Attachment.InstanceId, resourceType: "EC2 instance" };
  let m: RegExpExecArray | null;
  if ((m = /^ELB (app\/[^\s]+)/.exec(d))) return { resourceId: m[1], resourceType: "Application Load Balancer" };
  if ((m = /^ELB (net\/[^\s]+)/.exec(d)) || t === "network_load_balancer") return { resourceId: m?.[1] ?? id, resourceType: "Network Load Balancer" };
  if ((m = /^ELB (gwy\/[^\s]+)/.exec(d)) || t === "gateway_load_balancer") return { resourceId: m?.[1] ?? id, resourceType: "Gateway Load Balancer" };
  if ((m = /^ELB ([^\s/]+)$/.exec(d))) return { resourceId: m[1], resourceType: "Classic Load Balancer" };
  if ((m = /^VPC Endpoint Interface (vpce-[0-9a-f]+)/.exec(d)) || t === "vpc_endpoint") return { resourceId: m?.[1] ?? id, resourceType: "Interface VPC endpoint" };
  if (t === "transit_gateway") return { resourceId: id, resourceType: "Transit Gateway attachment" };
  if ((m = /^AWS Lambda VPC ENI-(.+?)-[0-9a-f-]{36}$/.exec(d)) || t === "lambda") return { resourceId: m?.[1] ? `lambda:${m[1]}` : id, resourceType: "Lambda function" };
  if (d === "RDSNetworkInterface") return { resourceId: id, resourceType: "RDS instance" };
  if ((m = /^ElastiCache (\S+)/.exec(d))) return { resourceId: m[1], resourceType: "ElastiCache node" };
  if ((m = /^Amazon EKS (\S+)/.exec(d))) return { resourceId: `eks:${m[1]}`, resourceType: "EKS control plane" };
  if ((m = /^arn:aws[a-z-]*:ecs:[^:]+:\d{12}:attachment\//.exec(d))) return { resourceId: id, resourceType: "ECS task" };
  return { resourceId: id, resourceType: "Network interface" };
}

/** Free across AZs (AWS pricing: ALB/CLB ↔ targets, PrivateLink, Transit Gateway). */
export function isCrossAzExempt(e: EniInfo | undefined): boolean {
  return Boolean(e && ["Application Load Balancer", "Classic Load Balancer", "Interface VPC endpoint", "Transit Gateway attachment"].includes(e.resourceType));
}

function defaultRouteOf(routes: { DestinationCidrBlock?: string; NatGatewayId?: string; GatewayId?: string; TransitGatewayId?: string; VpcPeeringConnectionId?: string; NetworkInterfaceId?: string; State?: string }[]): RouteTableInfo["defaultRoute"] {
  const r = routes.find((x) => x.DestinationCidrBlock === "0.0.0.0/0" && x.State !== "blackhole");
  if (!r) return { kind: "none" };
  if (r.NatGatewayId) return { kind: "nat", id: r.NatGatewayId };
  if (r.TransitGatewayId) return { kind: "tgw", id: r.TransitGatewayId };
  if (r.VpcPeeringConnectionId) return { kind: "pcx", id: r.VpcPeeringConnectionId };
  if (r.NetworkInterfaceId) return { kind: "eni", id: r.NetworkInterfaceId };
  if (r.GatewayId?.startsWith("igw-")) return { kind: "igw", id: r.GatewayId };
  if (r.GatewayId?.startsWith("vgw-")) return { kind: "vgw", id: r.GatewayId };
  return { kind: "other", id: r.GatewayId };
}

export function emptyTopology(regions: string[] = []): Topology {
  return { regions, enis: new Map(), ipIndex: new Map(), subnets: new Map(), routeTables: [], nats: new Map(), gatewayEndpoints: [], prefixLists: new Map(), flowLogs: [], vpcs: new Set(), warnings: [] };
}

/** Load one Region into the topology. Access denied on one call is a warning, not a failure. */
export async function loadRegion(topo: Topology, region: string, credentials: AwsCredentialProvider | undefined, ec2: Ec2Factory = defaultEc2): Promise<void> {
  const c = ec2(region, credentials);
  const call = async <T>(what: string, fn: () => Promise<T[]>, fallback: T[]): Promise<T[]> => {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      topo.warnings.push(isAccessDenied(err) ? `${region}: ${what} denied; grant ${what} (read-only) for full attribution.` : `${region}: ${what} failed: ${msg.slice(0, 200)}`);
      return fallback;
    }
  };
  const nats = await call<{ NatGatewayId?: string; VpcId?: string; SubnetId?: string; State?: string; NatGatewayAddresses?: { NetworkInterfaceId?: string }[] }>(
    "ec2:DescribeNatGateways",
    () => paginate<{ NatGatewayId?: string; VpcId?: string; SubnetId?: string; State?: string; NatGatewayAddresses?: { NetworkInterfaceId?: string }[] }>(async (t) => {
      const r = await c.send(new DescribeNatGatewaysCommand({ NextToken: t, MaxResults: 1000 }));
      return { items: r.NatGateways ?? [], next: r.NextToken };
    }),
    [] as { NatGatewayId?: string; VpcId?: string; SubnetId?: string; State?: string; NatGatewayAddresses?: { NetworkInterfaceId?: string }[] }[]
  );
  const natByEni = new Map<string, string>();
  const subnets = await call<{ SubnetId?: string; VpcId?: string; AvailabilityZone?: string; CidrBlock?: string }>(
    "ec2:DescribeSubnets",
    () => paginate<{ SubnetId?: string; VpcId?: string; AvailabilityZone?: string; CidrBlock?: string }>(async (t) => {
      const r = await c.send(new DescribeSubnetsCommand({ NextToken: t, MaxResults: 1000 }));
      return { items: r.Subnets ?? [], next: r.NextToken };
    }),
    [] as { SubnetId?: string; VpcId?: string; AvailabilityZone?: string; CidrBlock?: string }[]
  );
  for (const s of subnets) {
    if (!s.SubnetId || !s.VpcId) continue;
    topo.subnets.set(s.SubnetId, { id: s.SubnetId, region, vpcId: s.VpcId, az: s.AvailabilityZone ?? "", cidr: s.CidrBlock ? parseCidr(s.CidrBlock) : undefined, cidrText: s.CidrBlock ?? "" });
    topo.vpcs.add(`${region}|${s.VpcId}`);
  }
  for (const n of nats) {
    if (!n.NatGatewayId || n.State === "deleted") continue;
    const eniIds = (n.NatGatewayAddresses ?? []).map((a) => a.NetworkInterfaceId).filter((x): x is string => Boolean(x));
    for (const e of eniIds) natByEni.set(e, n.NatGatewayId);
    topo.nats.set(n.NatGatewayId, { id: n.NatGatewayId, region, vpcId: n.VpcId, subnetId: n.SubnetId, az: n.SubnetId ? topo.subnets.get(n.SubnetId)?.az : undefined, eniIds });
  }
  const enis = await call<NetworkInterface>(
    "ec2:DescribeNetworkInterfaces",
    () => paginate<NetworkInterface>(async (t) => {
      const r = await c.send(new DescribeNetworkInterfacesCommand({ NextToken: t, MaxResults: 1000 }));
      return { items: (r.NetworkInterfaces ?? []) as NetworkInterface[], next: r.NextToken };
    }),
    [] as NetworkInterface[]
  );
  for (const e of enis) {
    if (!e.NetworkInterfaceId) continue;
    const { resourceId, resourceType } = eniResource(e, natByEni);
    const privateIps = [...new Set([e.PrivateIpAddress, ...(e.PrivateIpAddresses ?? []).map((p) => p.PrivateIpAddress), ...(e.Ipv6Addresses ?? []).map((p) => p.Ipv6Address)].filter((x): x is string => Boolean(x)))];
    const publicIps = [...new Set([e.Association?.PublicIp, ...(e.PrivateIpAddresses ?? []).map((p) => p.Association?.PublicIp)].filter((x): x is string => Boolean(x)))];
    const info: EniInfo = {
      id: e.NetworkInterfaceId,
      region,
      az: e.AvailabilityZone,
      vpcId: e.VpcId,
      subnetId: e.SubnetId,
      interfaceType: e.InterfaceType ?? "interface",
      resourceId,
      resourceType,
      privateIps,
      publicIps,
    };
    topo.enis.set(info.id, info);
    for (const ip of [...privateIps, ...publicIps]) topo.ipIndex.set(ip, info);
  }
  const rts = await call<{ RouteTableId?: string; VpcId?: string; Associations?: { Main?: boolean; SubnetId?: string }[]; Routes?: [] }>(
    "ec2:DescribeRouteTables",
    () => paginate<{ RouteTableId?: string; VpcId?: string; Associations?: { Main?: boolean; SubnetId?: string }[]; Routes?: [] }>(async (t) => {
      const r = await c.send(new DescribeRouteTablesCommand({ NextToken: t, MaxResults: 100 }));
      return { items: r.RouteTables ?? [], next: r.NextToken };
    }),
    [] as { RouteTableId?: string; VpcId?: string; Associations?: { Main?: boolean; SubnetId?: string }[]; Routes?: [] }[]
  );
  for (const rt of rts) {
    if (!rt.RouteTableId || !rt.VpcId) continue;
    topo.routeTables.push({
      id: rt.RouteTableId,
      region,
      vpcId: rt.VpcId,
      main: (rt.Associations ?? []).some((a) => a.Main),
      subnetIds: (rt.Associations ?? []).map((a) => a.SubnetId).filter((x): x is string => Boolean(x)),
      defaultRoute: defaultRouteOf(rt.Routes ?? []),
    });
  }
  const endpoints = await call<{ VpcEndpointId?: string; VpcId?: string; ServiceName?: string; State?: string; RouteTableIds?: string[]; VpcEndpointType?: string }>(
    "ec2:DescribeVpcEndpoints",
    () => paginate<{ VpcEndpointId?: string; VpcId?: string; ServiceName?: string; State?: string; RouteTableIds?: string[]; VpcEndpointType?: string }>(async (t) => {
      const r = await c.send(new DescribeVpcEndpointsCommand({ NextToken: t, MaxResults: 1000, Filters: [{ Name: "vpc-endpoint-type", Values: ["Gateway"] }] }));
      return { items: r.VpcEndpoints ?? [], next: r.NextToken };
    }),
    [] as { VpcEndpointId?: string; VpcId?: string; ServiceName?: string; State?: string; RouteTableIds?: string[]; VpcEndpointType?: string }[]
  );
  for (const ep of endpoints) {
    const svc = ep.ServiceName?.endsWith(".s3") ? "s3" : ep.ServiceName?.endsWith(".dynamodb") ? "dynamodb" : undefined;
    if (!svc || !ep.VpcEndpointId || !ep.VpcId || (ep.VpcEndpointType && ep.VpcEndpointType !== "Gateway")) continue;
    if (ep.State && !/available/i.test(ep.State)) continue;
    topo.gatewayEndpoints.push({ id: ep.VpcEndpointId, region, vpcId: ep.VpcId, service: svc, routeTableIds: ep.RouteTableIds ?? [] });
  }
  const pls = await call<{ PrefixListId?: string; PrefixListName?: string; OwnerId?: string }>(
    "ec2:DescribeManagedPrefixLists",
    async () => {
      const r = await c.send(new DescribeManagedPrefixListsCommand({ Filters: [{ Name: "prefix-list-name", Values: [`com.amazonaws.${region}.s3`, `com.amazonaws.${region}.dynamodb`] }] }));
      return (r.PrefixLists ?? []) as { PrefixListId?: string; PrefixListName?: string; OwnerId?: string }[];
    },
    [] as { PrefixListId?: string; PrefixListName?: string; OwnerId?: string }[]
  );
  const lists = { s3: [] as Cidr[], dynamodb: [] as Cidr[] };
  for (const pl of pls) {
    if (!pl.PrefixListId || (pl.OwnerId && pl.OwnerId !== "AWS")) continue;
    const svc = pl.PrefixListName === `com.amazonaws.${region}.s3` ? "s3" : pl.PrefixListName === `com.amazonaws.${region}.dynamodb` ? "dynamodb" : undefined;
    if (!svc) continue;
    const entries = await call<{ Cidr?: string }>(
      "ec2:GetManagedPrefixListEntries",
      () => paginate<{ Cidr?: string }>(async (t) => {
        const r = await c.send(new GetManagedPrefixListEntriesCommand({ PrefixListId: pl.PrefixListId, NextToken: t, MaxResults: 100 }));
        return { items: (r.Entries ?? []) as { Cidr?: string }[], next: r.NextToken };
      }),
      [] as { Cidr?: string }[]
  );
    for (const e of entries) {
      const cidr = e.Cidr ? parseCidr(e.Cidr) : undefined;
      if (cidr) lists[svc].push(cidr);
    }
  }
  topo.prefixLists.set(region, lists);
  const fls = await call<{ FlowLogId?: string; ResourceId?: string; LogDestinationType?: string; LogDestination?: string; LogGroupName?: string; LogFormat?: string; FlowLogStatus?: string }>(
    "ec2:DescribeFlowLogs",
    () => paginate<{ FlowLogId?: string; ResourceId?: string; LogDestinationType?: string; LogDestination?: string; LogGroupName?: string; LogFormat?: string; FlowLogStatus?: string }>(async (t) => {
      const r = await c.send(new DescribeFlowLogsCommand({ NextToken: t, MaxResults: 1000 }));
      return { items: r.FlowLogs ?? [], next: r.NextToken };
    }),
    [] as { FlowLogId?: string; ResourceId?: string; LogDestinationType?: string; LogDestination?: string; LogGroupName?: string; LogFormat?: string; FlowLogStatus?: string }[]
  );
  for (const f of fls) {
    if (!f.FlowLogId || !f.ResourceId) continue;
    topo.flowLogs.push({ id: f.FlowLogId, region, resourceId: f.ResourceId, destinationType: f.LogDestinationType ?? "cloud-watch-logs", destination: f.LogDestination, logGroupName: f.LogGroupName, logFormat: f.LogFormat, status: f.FlowLogStatus });
  }
}

export async function loadTopology(regions: string[], credentials: AwsCredentialProvider | undefined, ec2: Ec2Factory = defaultEc2): Promise<Topology> {
  const topo = emptyTopology(regions);
  for (const r of regions) await loadRegion(topo, r, credentials, ec2);
  return topo;
}

/* ── lookups ────────────────────────────────────────────────────────────── */

/** Subnet holding an IPv4 address (for peers whose ENI no longer exists, e.g. short-lived tasks). */
export function subnetForIp(topo: Topology, ip: string): SubnetInfo | undefined {
  const n = ipv4ToInt(ip);
  if (n === undefined) return undefined;
  let best: SubnetInfo | undefined;
  for (const s of topo.subnets.values()) if (s.cidr && cidrContains(s.cidr, n) && (!best || (best.cidr && s.cidr.bits > best.cidr.bits))) best = s;
  return best;
}

export function routeTableForSubnet(topo: Topology, subnetId: string | undefined): RouteTableInfo | undefined {
  if (!subnetId) return undefined;
  const sub = topo.subnets.get(subnetId);
  return topo.routeTables.find((rt) => rt.subnetIds.includes(subnetId)) ?? (sub ? topo.routeTables.find((rt) => rt.vpcId === sub.vpcId && rt.main) : undefined);
}

/** "s3" / "dynamodb" when the address is in the Region's AWS-managed prefix list. */
export function gatewayServiceForIp(topo: Topology, region: string, ip: string): "s3" | "dynamodb" | undefined {
  const n = ipv4ToInt(ip);
  const pl = topo.prefixLists.get(region);
  if (n === undefined || !pl) return undefined;
  if (pl.s3.some((c) => cidrContains(c, n))) return "s3";
  if (pl.dynamodb.some((c) => cidrContains(c, n))) return "dynamodb";
  return undefined;
}

export function hasGatewayEndpoint(topo: Topology, routeTableId: string | undefined, service: "s3" | "dynamodb"): boolean {
  return Boolean(routeTableId && topo.gatewayEndpoints.some((g) => g.service === service && g.routeTableIds.includes(routeTableId)));
}
