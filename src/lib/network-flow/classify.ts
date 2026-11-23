/**
 * Classify one aggregated flow-log row into the data-transfer charges it
 * causes (pure). Rows are read from the logging ENI's point of view; each ENI
 * counts its own in and out bytes, which is how AWS bills inter-AZ transfer
 * (both sides pay). NAT gateway ENIs are skipped: the traffic is counted once,
 * on the source ENI, through its subnet's route table (no double counting).
 *
 * AWS pricing rules encoded here (EC2 on-demand pricing, data transfer):
 * - same AZ over private IPs: free; across AZs (incl. VPC peering): billed both ways;
 *   public / Elastic IPs inside the Region: billed as regional transfer
 * - ALB / CLB ↔ targets, PrivateLink and Transit Gateway ENIs across AZs: free
 * - NAT gateway: data processing on every byte both ways, plus inter-AZ when the
 *   NAT is in another AZ, plus internet egress for outbound internet traffic
 * - S3 / DynamoDB in the same Region: free over a gateway endpoint or an IGW
 * - inter-Region: billed on egress only; inbound internet: free
 */
import { isPrivateAddress } from "./parse";
import { gatewayServiceForIp, hasGatewayEndpoint, isCrossAzExempt, routeTableForSubnet, subnetForIp, type EniInfo, type Topology } from "./topology";
import type { FlowAggregate, FlowDirection } from "./types";

export interface Charge {
  direction: FlowDirection;
  bytes: number;
  peerKey: string;
  peerLabel: string;
  /** Same-Region S3 / DynamoDB destination (prefix-list match). */
  service?: "s3" | "dynamodb";
  /** NAT gateway on the path. */
  natId?: string;
  /** This inter-AZ charge exists only because the NAT is in another AZ. */
  viaNatCrossAz?: boolean;
  /** Route table of the logging ENI's subnet (for endpoint recommendations). */
  routeTableId?: string;
}

export type Classified = { eni: EniInfo; egress: boolean | undefined; charges: Charge[] } | { skip: "unknown-eni" | "nat-eni" };

const SVC_LABEL = { s3: "Amazon S3 (same Region)", dynamodb: "Amazon DynamoDB (same Region)" };

export function classifyFlow(row: FlowAggregate, topo: Topology): Classified {
  const eni = topo.enis.get(row.interfaceId);
  if (!eni) return { skip: "unknown-eni" };
  if (eni.resourceType === "NAT gateway") return { skip: "nat-eni" };
  const own = new Set([...eni.privateIps, ...eni.publicIps]);
  let egress: boolean | undefined;
  if (row.flowDirection) egress = row.flowDirection === "egress";
  else if (own.has(row.srcaddr)) egress = true;
  else if (own.has(row.dstaddr)) egress = false;
  const b = row.bytes;
  if (egress === undefined) return { eni, egress, charges: [{ direction: "other", bytes: b, peerKey: "forwarded", peerLabel: "Forwarded traffic (neither address on this ENI)" }] };
  const peer = egress ? row.dstaddr : row.srcaddr;
  const rt = routeTableForSubnet(topo, eni.subnetId);
  const base = rt ? { routeTableId: rt.id } : {};

  // 1. Peer is a known ENI (private or public IP) or sits in a known subnet.
  const peerEni = topo.ipIndex.get(peer);
  const peerSubnet = peerEni ? undefined : isPrivateAddress(peer) ? subnetForIp(topo, peer) : undefined;
  if (peerEni || peerSubnet) {
    const peerRegion = peerEni?.region ?? peerSubnet!.region;
    const peerAz = peerEni?.az ?? peerSubnet!.az;
    const peerKey = peerEni?.resourceId ?? peerSubnet!.id;
    const peerLabel = peerEni ? `${peerEni.resourceType} ${peerEni.resourceId}` : `subnet ${peerSubnet!.id} (${peerSubnet!.cidrText})`;
    if (peerRegion !== eni.region) return { eni, egress, charges: [{ direction: egress ? "cross-region" : "inbound", bytes: b, peerKey: peerRegion, peerLabel: `${peerLabel} in ${peerRegion}`, ...base }] };
    const viaPublicIp = Boolean(peerEni?.publicIps.includes(peer));
    if (viaPublicIp && rt?.defaultRoute.kind === "nat") return natCharges(topo, eni, egress, b, peerKey, peerLabel, undefined, rt.defaultRoute.id, rt.id, true);
    if (viaPublicIp) return { eni, egress, charges: [{ direction: "inter-az", bytes: b, peerKey, peerLabel: `${peerLabel} (public IP)`, ...base }] };
    if (!eni.az || !peerAz) return { eni, egress, charges: [{ direction: "other", bytes: b, peerKey, peerLabel, ...base }] };
    if (eni.az === peerAz) return { eni, egress, charges: [{ direction: "intra-az", bytes: b, peerKey, peerLabel, ...base }] };
    const exempt = isCrossAzExempt(eni) || isCrossAzExempt(peerEni) || (eni.resourceType === "RDS instance" && peerEni?.resourceType === "RDS instance");
    return { eni, egress, charges: [{ direction: exempt ? "lb-exempt" : "inter-az", bytes: b, peerKey, peerLabel, ...base }] };
  }
  // 2. Unknown private peer: peered VPC in another account, on-premises (VPN / Direct Connect), TGW.
  if (isPrivateAddress(peer)) return { eni, egress, charges: [{ direction: "other", bytes: b, peerKey: "private-unknown", peerLabel: "Private address outside the scanned VPCs", ...base }] };
  // 3. Public peer.
  const service = gatewayServiceForIp(topo, eni.region, peer);
  if (service && hasGatewayEndpoint(topo, rt?.id, service)) return { eni, egress, charges: [{ direction: "gateway-endpoint", bytes: b, peerKey: service, peerLabel: SVC_LABEL[service], service, ...base }] };
  const route = rt?.defaultRoute.kind ?? "none";
  if (route === "nat") return natCharges(topo, eni, egress, b, service ?? "internet", service ? SVC_LABEL[service] : "Internet", service, rt!.defaultRoute.id, rt!.id, false);
  if (route === "igw" && eni.publicIps.length) {
    if (service) return { eni, egress, charges: [{ direction: "aws-same-region", bytes: b, peerKey: service, peerLabel: SVC_LABEL[service], service, ...base }] };
    return { eni, egress, charges: [{ direction: egress ? "internet" : "inbound", bytes: b, peerKey: "internet", peerLabel: "Internet", ...base }] };
  }
  return { eni, egress, charges: [{ direction: "other", bytes: b, peerKey: route === "none" ? "no-route" : route, peerLabel: route === "none" ? "Public address without a default route (unclassified)" : `Public address via ${route} (VPN / Transit Gateway / peering)`, ...base }] };
}

function natCharges(topo: Topology, eni: EniInfo, egress: boolean, b: number, peerKey: string, peerLabel: string, service: "s3" | "dynamodb" | undefined, natId: string | undefined, routeTableId: string, regionalPeer: boolean): Classified {
  const nat = natId ? topo.nats.get(natId) : undefined;
  const charges: Charge[] = [{ direction: "nat", bytes: b, peerKey, peerLabel, natId, routeTableId, ...(service ? { service } : {}) }];
  if (nat?.az && eni.az && nat.az !== eni.az) charges.push({ direction: "inter-az", bytes: b, peerKey: nat.id, peerLabel: `NAT gateway ${nat.id} in ${nat.az}`, natId, viaNatCrossAz: true, routeTableId, ...(service ? { service } : {}) });
  // Outbound internet via NAT is billed as internet egress (not for same-Region S3/DynamoDB, not for in-Region public IPs: those are regional).
  if (egress && !service && !regionalPeer) charges.push({ direction: "internet", bytes: b, peerKey: "internet", peerLabel: "Internet (via NAT)", natId, routeTableId });
  if (egress && regionalPeer) charges.push({ direction: "inter-az", bytes: b, peerKey, peerLabel: `${peerLabel} (public IP via NAT)`, natId, routeTableId });
  return { eni, egress, charges };
}
