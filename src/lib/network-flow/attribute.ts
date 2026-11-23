/**
 * Join classified flow-log bytes with billed data-transfer lines (pure).
 *
 * Per Region × billed direction the bill gives cost C and usage U (GB); flow
 * logs give observed GB per ENI (G in total). Each ENI gets
 *   gb × (C / U) × min(1, U / G)
 * so attributed cost never exceeds the bill, observed traffic is priced at the
 * account's own effective rate (tiers, discounts and credits included), and
 * whatever flow logs don't explain stays visible as "unattributed".
 */
import { round2, type CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import { classifyFlow, type Charge } from "./classify";
import type { EniInfo, Topology } from "./topology";
import {
  BILLED_DIRECTIONS,
  type BillLine,
  type BillSummary,
  type BilledDirection,
  type CostBucket,
  type CoverageNote,
  type DirectionSummary,
  type FlowDirection,
  type FlowReadResult,
  type NetworkFlowReport,
  type NetworkFlowSource,
  type TopTalker,
} from "./types";

export const NETWORK_FLOW_CHECK_ID = "network.flow-cost";
const GB = 1024 ** 3;
const DAYS_PER_MONTH = 365 / 12;
/** Opportunities below these monthly savings (bill currency) are not raised: not worth a change. */
export const MIN_ENDPOINT_SAVING = 5;
export const MIN_NAT_AZ_SAVING = 10;
export const MIN_CHATTER_SAVING = 25;
/** Hours per month used to price an extra NAT gateway (AWS pricing convention). */
const HOURS_PER_MONTH = 730;

const isBilled = (d: FlowDirection): d is BilledDirection => (BILLED_DIRECTIONS as readonly string[]).includes(d);

export interface AttributeInput {
  flow: FlowReadResult;
  bill: BillSummary;
  topo: Topology;
  window: { start: string; end: string };
  source: NetworkFlowSource | "fixture";
  accountId: string;
  /** NAT gateway hour rate per Region from the bill (cost / hours), for the per-AZ NAT trade-off. */
  natHourRate?: Map<string, number>;
  now?: Date;
}

interface Obs {
  eni: EniInfo;
  charge: Charge;
}

function bucket(key: string, label: string, region: string, extra: Partial<CostBucket> = {}): CostBucket {
  return { key, label, region, gb: {}, cost: {}, totalCost: 0, totalGb: 0, ...extra };
}

function addTo(b: CostBucket, d: FlowDirection, gb: number, cost: number) {
  b.gb[d] = (b.gb[d] ?? 0) + gb;
  b.totalGb += gb;
  if (isBilled(d) && cost) {
    b.cost[d] = (b.cost[d] ?? 0) + cost;
    b.totalCost += cost;
  }
}

function finish(list: Iterable<CostBucket>, limit = 100): CostBucket[] {
  return [...list]
    .map((b) => ({
      ...b,
      totalCost: round2(b.totalCost),
      totalGb: Math.round(b.totalGb * 1000) / 1000,
      cost: Object.fromEntries(Object.entries(b.cost).map(([k, v]) => [k, round2(v)])),
      gb: Object.fromEntries(Object.entries(b.gb).map(([k, v]) => [k, Math.round(v * 1000) / 1000])),
    }))
    .sort((a, b) => b.totalCost - a.totalCost || b.totalGb - a.totalGb || a.key.localeCompare(b.key))
    .slice(0, limit);
}

export function windowDays(w: { start: string; end: string }): number {
  return Math.max(1, Math.round((Date.parse(`${w.end}T00:00:00Z`) - Date.parse(`${w.start}T00:00:00Z`)) / 86_400_000));
}

export function attribute(input: AttributeInput): NetworkFlowReport {
  const { flow, bill, topo } = input;
  const days = windowDays(input.window);
  const monthly = DAYS_PER_MONTH / days;
  const warnings = [...flow.warnings, ...bill.warnings, ...topo.warnings];

  // ── classify flows ──
  const obs: Obs[] = [];
  let unknownInterfaces = 0;
  let skippedNatRows = 0;
  const unknownEnis = new Set<string>();
  for (const row of flow.rows) {
    const c = classifyFlow(row, topo);
    if ("skip" in c) {
      if (c.skip === "nat-eni") skippedNatRows += 1;
      else {
        unknownInterfaces += 1;
        unknownEnis.add(row.interfaceId);
      }
      continue;
    }
    for (const charge of c.charges) obs.push({ eni: c.eni, charge });
  }
  if (unknownEnis.size) warnings.push(`${unknownEnis.size} network interface(s) in the flow logs no longer exist or are outside the scanned Regions; their traffic is left unattributed.`);

  // ── bill per Region × direction ──
  const billed = new Map<string, { cost: number; gb: number }>();
  const outside: NetworkFlowReport["billOutsideVpc"] = [];
  let outsideVpcCost = 0;
  let otherNetworkCost = 0;
  for (const l of bill.lines) {
    if ((BILLED_DIRECTIONS as readonly string[]).includes(l.category)) {
      const k = `${l.region}|${l.category}`;
      const cur = billed.get(k) ?? { cost: 0, gb: 0 };
      cur.cost += l.cost;
      cur.gb += l.usageGb;
      billed.set(k, cur);
    } else if (l.category === "outside-vpc" || l.category === "other-network") {
      if (l.category === "outside-vpc") outsideVpcCost += l.cost;
      else otherNetworkCost += l.cost;
      if (l.cost) outside.push({ service: l.service, usageType: l.usageType, region: l.region, cost: round2(l.cost), usageGb: Math.round(l.usageGb * 1000) / 1000 });
    }
  }

  // ── observed GB per Region × direction ──
  const observed = new Map<string, number>();
  for (const o of obs) {
    if (!isBilled(o.charge.direction)) continue;
    const k = `${o.eni.region}|${o.charge.direction}`;
    observed.set(k, (observed.get(k) ?? 0) + o.charge.bytes / GB);
  }
  const keys = new Set([...billed.keys(), ...observed.keys()]);
  const factor = new Map<string, number>();
  const directions: DirectionSummary[] = [];
  for (const k of keys) {
    const [region, direction] = k.split("|") as [string, BilledDirection];
    const b = billed.get(k) ?? { cost: 0, gb: 0 };
    const g = observed.get(k) ?? 0;
    const rate = b.gb > 0 ? b.cost / b.gb : undefined;
    const scale = b.gb > 0 && g > b.gb ? b.gb / g : 1;
    factor.set(k, rate !== undefined ? rate * scale : 0);
    const attributed = rate !== undefined ? Math.min(b.cost, g * rate * scale) : 0;
    directions.push({
      direction,
      region,
      billedCost: round2(b.cost),
      billedGb: Math.round(b.gb * 1000) / 1000,
      observedGb: Math.round(g * 1000) / 1000,
      attributedCost: round2(attributed),
      unattributedCost: round2(b.cost - attributed),
      ...(rate !== undefined ? { ratePerGb: Math.round(rate * 1e6) / 1e6 } : {}),
      scaled: scale < 1,
    });
    if (g > 0 && b.gb === 0) warnings.push(`${region}: flow logs show ${g.toFixed(2)} GB of ${direction} traffic but the bill has no matching charge in this window (free tier, credits, or bill data not yet available); priced at 0.`);
  }
  directions.sort((a, b) => b.billedCost - a.billedCost || a.region.localeCompare(b.region) || a.direction.localeCompare(b.direction));
  const billedTopoMissing = directions.filter((d) => d.billedCost > 0 && !topo.regions.includes(d.region));
  for (const d of billedTopoMissing) warnings.push(`${d.region}: ${d.direction} charges (${d.billedCost.toFixed(2)} ${bill.currency}) but this Region is not scanned; add it to the AWS module Regions to attribute them.`);

  // ── buckets ──
  const byEni = new Map<string, CostBucket>();
  const byResource = new Map<string, CostBucket>();
  const bySubnet = new Map<string, CostBucket>();
  const byVpc = new Map<string, CostBucket>();
  const pairs = new Map<string, TopTalker>();
  const costOf = (o: Obs) => (isBilled(o.charge.direction) ? (o.charge.bytes / GB) * (factor.get(`${o.eni.region}|${o.charge.direction}`) ?? 0) : 0);
  for (const o of obs) {
    const { eni, charge } = o;
    const gb = charge.bytes / GB;
    const cost = costOf(o);
    const loc = { vpcId: eni.vpcId, subnetId: eni.subnetId, az: eni.az };
    const get = (m: Map<string, CostBucket>, key: string, make: () => CostBucket) => {
      let x = m.get(key);
      if (!x) m.set(key, (x = make()));
      return x;
    };
    addTo(get(byEni, eni.id, () => bucket(eni.id, `${eni.id} (${eni.resourceType} ${eni.resourceId})`, eni.region, { ...loc, resourceType: eni.resourceType })), charge.direction, gb, cost);
    addTo(get(byResource, `${eni.region}|${eni.resourceId}`, () => bucket(eni.resourceId, `${eni.resourceType} ${eni.resourceId}`, eni.region, { vpcId: eni.vpcId, resourceType: eni.resourceType })), charge.direction, gb, cost);
    if (eni.subnetId) addTo(get(bySubnet, eni.subnetId, () => bucket(eni.subnetId!, `${eni.subnetId} (${topo.subnets.get(eni.subnetId!)?.cidrText ?? "?"}, ${eni.az ?? "?"})`, eni.region, loc)), charge.direction, gb, cost);
    if (eni.vpcId) addTo(get(byVpc, `${eni.region}|${eni.vpcId}`, () => bucket(eni.vpcId!, eni.vpcId!, eni.region, { vpcId: eni.vpcId })), charge.direction, gb, cost);
    const pk = `${eni.region}|${eni.resourceId}|${charge.peerKey}|${charge.direction}`;
    const p = pairs.get(pk) ?? { from: eni.resourceId, fromLabel: `${eni.resourceType} ${eni.resourceId}`, to: charge.peerKey, toLabel: charge.peerLabel, direction: charge.direction, region: eni.region, gb: 0, cost: 0 };
    p.gb += gb;
    p.cost += cost;
    pairs.set(pk, p);
  }
  const topTalkers = [...pairs.values()]
    .map((p) => ({ ...p, gb: Math.round(p.gb * 1000) / 1000, cost: round2(p.cost) }))
    .filter((p) => p.gb > 0)
    .sort((a, b) => b.cost - a.cost || b.gb - a.gb || a.from.localeCompare(b.from))
    .slice(0, 25);

  // ── coverage: VPCs with / without flow logs ──
  const coverage: CoverageNote[] = [];
  for (const v of topo.vpcs) {
    const [region, vpcId] = v.split("|") as [string, string];
    const subnetIds = [...topo.subnets.values()].filter((s) => s.vpcId === vpcId).map((s) => s.id);
    const eniIds = [...topo.enis.values()].filter((e) => e.vpcId === vpcId).map((e) => e.id);
    const fls = topo.flowLogs.filter((f) => f.region === region && (f.resourceId === vpcId || subnetIds.includes(f.resourceId) || eniIds.includes(f.resourceId)));
    const active = fls.filter((f) => !f.status || f.status === "ACTIVE");
    coverage.push({ region, vpcId, hasFlowLog: active.length > 0, ...(active.length ? {} : { detail: fls.length ? "Flow log exists but is not active" : "No flow log: this VPC's traffic stays unattributed" }) });
  }
  coverage.sort((a, b) => Number(a.hasFlowLog) - Number(b.hasFlowLog) || a.vpcId.localeCompare(b.vpcId));

  const opportunities = buildOpportunities({ obs, costOf, topo, monthly, days, currency: bill.currency, accountId: input.accountId, natHourRate: input.natHourRate, factor });

  const billedCost = directions.reduce((s, d) => s + d.billedCost, 0);
  const attributedCost = directions.reduce((s, d) => s + d.attributedCost, 0);
  return {
    source: input.source,
    billSource: bill.source,
    currency: bill.currency,
    window: { ...input.window, days },
    regions: topo.regions,
    directions,
    totals: { billedCost: round2(billedCost), attributedCost: round2(attributedCost), unattributedCost: round2(billedCost - attributedCost), outsideVpcCost: round2(outsideVpcCost), otherNetworkCost: round2(otherNetworkCost) },
    byVpc: finish(byVpc.values()),
    bySubnet: finish(bySubnet.values()),
    byResource: finish(byResource.values()),
    byEni: finish(byEni.values()),
    topTalkers,
    opportunities,
    coverage,
    billOutsideVpc: outside.sort((a, b) => b.cost - a.cost).slice(0, 50),
    flow: { rows: flow.rows.length, truncated: flow.truncated, fields: flow.fields, bytesScanned: flow.bytesScanned, objectsRead: flow.objectsRead, unknownInterfaces, skippedNatRows },
    warnings: [...new Set(warnings)],
    generatedAt: (input.now ?? new Date()).toISOString(),
  };
}

/* ── opportunities ──────────────────────────────────────────────────────── */

interface OppInput {
  obs: Obs[];
  costOf: (o: Obs) => number;
  topo: Topology;
  monthly: number;
  days: number;
  currency: string;
  accountId: string;
  natHourRate?: Map<string, number>;
  factor: Map<string, number>;
}

function opp(p: {
  id: string;
  resourceId: string;
  type: string;
  region: string;
  accountId: string;
  current: number;
  saving: number;
  currency: string;
  confidence: number;
  risk: CostOpportunity["analysis"]["risk"];
  effort: CostOpportunity["analysis"]["effort"];
  days: number;
  basis: string;
  evidence: string;
  raw: unknown;
  summary: string;
  reasoning: string;
  implementation: string;
}): CostOpportunity {
  return {
    id: p.id,
    resource: { id: p.resourceId, type: p.type, accountId: p.accountId, region: p.region, tags: {} },
    economics: {
      currentMonthlyCost: round2(p.current),
      estimatedMonthlySaving: round2(p.saving),
      estimatedAnnualSaving: round2(p.saving * 12),
      savingPercent: p.current > 0 ? Math.round((p.saving / p.current) * 100) : 0,
      currency: p.currency,
      basis: p.basis,
    },
    analysis: { category: "architecture", confidence: p.confidence, risk: p.risk, effort: p.effort, lookbackDays: p.days },
    evidence: [{ summary: p.evidence, raw: p.raw }],
    recommendation: { summary: p.summary, reasoning: p.reasoning, implementation: p.implementation },
    checkId: NETWORK_FLOW_CHECK_ID,
    status: "open",
  };
}

const gbStr = (gb: number) => (gb >= 100 ? gb.toFixed(0) : gb.toFixed(2));

function buildOpportunities(x: OppInput): CostOpportunity[] {
  const out: CostOpportunity[] = [];
  const m = (v: number) => v * x.monthly;

  // 1. NAT traffic to same-Region S3 / DynamoDB → gateway endpoint (free). Saves the NAT
  //    processing and any inter-AZ hop to the NAT for exactly those bytes.
  const gwe = new Map<string, { region: string; vpcId: string; service: "s3" | "dynamodb"; natGb: number; natCost: number; azCost: number; rts: Set<string>; nats: Set<string>; resources: Map<string, number> }>();
  for (const o of x.obs) {
    const c = o.charge;
    if (!c.service || !c.natId || (c.direction !== "nat" && !(c.direction === "inter-az" && c.viaNatCrossAz))) continue;
    const k = `${o.eni.region}|${o.eni.vpcId}|${c.service}`;
    const g = gwe.get(k) ?? { region: o.eni.region, vpcId: o.eni.vpcId ?? "?", service: c.service, natGb: 0, natCost: 0, azCost: 0, rts: new Set(), nats: new Set(), resources: new Map() };
    const cost = x.costOf(o);
    if (c.direction === "nat") {
      g.natGb += c.bytes / GB;
      g.natCost += cost;
      g.resources.set(o.eni.resourceId, (g.resources.get(o.eni.resourceId) ?? 0) + c.bytes / GB);
    } else g.azCost += cost;
    if (c.routeTableId) g.rts.add(c.routeTableId);
    g.nats.add(c.natId);
    gwe.set(k, g);
  }
  for (const g of gwe.values()) {
    const saving = m(g.natCost + g.azCost);
    if (!(x.factor.get(`${g.region}|nat`) ?? 0) || saving < MIN_ENDPOINT_SAVING) continue;
    const svcName = g.service === "s3" ? "S3" : "DynamoDB";
    const rts = [...g.rts].sort();
    const top = [...g.resources.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([r, gb]) => `${r} (${gbStr(gb)} GB)`);
    out.push(
      opp({
        id: `netflow-gwe-${g.region}-${g.vpcId}-${g.service}`,
        resourceId: g.vpcId,
        type: "AWS::EC2::VPC",
        region: g.region,
        accountId: x.accountId,
        current: m(g.natCost + g.azCost),
        saving,
        currency: x.currency,
        confidence: 0.85,
        risk: "low",
        effort: "minutes",
        days: x.days,
        basis: `${gbStr(g.natGb)} GB to ${svcName} through NAT gateway(s) ${[...g.nats].join(", ")} in ${x.days} days (flow logs, matched to the AWS-managed com.amazonaws.${g.region}.${g.service} prefix list), priced at this account's billed NAT processing${g.azCost ? " and inter-AZ" : ""} rate, scaled to a month. Gateway endpoints have no hourly or per-GB charge.`,
        evidence: `${top.join(", ")} reach ${svcName} in ${g.region} through a NAT gateway; no ${svcName} gateway endpoint is associated with route table(s) ${rts.join(", ") || "(main)"}.`,
        raw: { vpcId: g.vpcId, service: g.service, natGb: g.natGb, routeTables: rts, natGateways: [...g.nats], topResources: top },
        summary: `Add a ${svcName} gateway endpoint to ${g.vpcId} (${g.region})`,
        reasoning: `Same-Region ${svcName} traffic from private subnets currently pays NAT gateway data processing on every byte. A gateway endpoint routes it privately at no charge. Check bucket or table policies that restrict by aws:SourceIp (they would need aws:SourceVpce instead); buckets in other Regions keep using the NAT.`,
        implementation: `aws ec2 create-vpc-endpoint --region ${g.region} --vpc-id ${g.vpcId} --vpc-endpoint-type Gateway --service-name com.amazonaws.${g.region}.${g.service} --route-table-ids ${rts.join(" ") || "<route-table-ids>"}  # or aws_vpc_endpoint in Terraform. Sightline never makes this change.`,
      })
    );
  }

  // 2. Inter-AZ traffic to a NAT gateway in another AZ (excluding S3/DynamoDB bytes counted above)
  //    → a NAT gateway per AZ, only when the saved transfer beats the extra NAT's hourly cost.
  const natAz = new Map<string, { region: string; natId: string; vpcId: string; az: string; gb: number; cost: number; subnets: Set<string> }>();
  for (const o of x.obs) {
    const c = o.charge;
    if (c.direction !== "inter-az" || !c.viaNatCrossAz || c.service || !c.natId || !o.eni.az) continue;
    const k = `${o.eni.region}|${c.natId}|${o.eni.az}`;
    const g = natAz.get(k) ?? { region: o.eni.region, natId: c.natId, vpcId: o.eni.vpcId ?? "?", az: o.eni.az, gb: 0, cost: 0, subnets: new Set() };
    g.gb += c.bytes / GB;
    g.cost += x.costOf(o);
    if (o.eni.subnetId) g.subnets.add(o.eni.subnetId);
    natAz.set(k, g);
  }
  for (const g of natAz.values()) {
    const hourRate = x.natHourRate?.get(g.region);
    if (!hourRate) continue; // no billed NAT hour rate: the trade-off can't be priced, so no recommendation
    const extraNat = hourRate * HOURS_PER_MONTH;
    const saving = m(g.cost) - extraNat;
    if (saving < MIN_NAT_AZ_SAVING) continue;
    const nat = x.topo.nats.get(g.natId);
    out.push(
      opp({
        id: `netflow-nat-az-${g.region}-${g.natId}-${g.az}`,
        resourceId: g.natId,
        type: "AWS::EC2::NatGateway",
        region: g.region,
        accountId: x.accountId,
        current: m(g.cost),
        saving,
        currency: x.currency,
        confidence: 0.6,
        risk: "medium",
        effort: "hours",
        days: x.days,
        basis: `${gbStr(g.gb)} GB in ${x.days} days crossed from ${g.az} to NAT gateway ${g.natId}${nat?.az ? ` in ${nat.az}` : ""}, priced at the billed inter-AZ rate and scaled to a month, minus one extra NAT gateway at the billed hourly rate (${extraNat.toFixed(2)} ${x.currency}/month). NAT data processing is unchanged.`,
        evidence: `Subnets ${[...g.subnets].sort().join(", ")} in ${g.az} route 0.0.0.0/0 to ${g.natId}${nat?.az ? ` in ${nat.az}` : ""}, so every byte also pays inter-AZ transfer.`,
        raw: { natGateway: g.natId, natAz: nat?.az, sourceAz: g.az, gb: g.gb, subnets: [...g.subnets], extraNatMonthly: extraNat },
        summary: `Add a NAT gateway in ${g.az} for ${g.vpcId} instead of crossing to ${g.natId}`,
        reasoning: `Traffic from ${g.az} pays inter-AZ transfer to reach a NAT gateway in another AZ. A NAT gateway per AZ (with each AZ's route table pointing at its own NAT) removes that charge and also removes a cross-AZ dependency. The saving is net of the new gateway's hourly charge.`,
        implementation: `Create a NAT gateway in a public subnet in ${g.az}, then point the route tables of ${[...g.subnets].sort().join(", ")} at it (aws_nat_gateway + aws_route in Terraform). Sightline never makes this change.`,
      })
    );
  }

  // 3. Inter-AZ chatter between two resources (both directions, both sides' bills) → AZ affinity.
  const chat = new Map<string, { region: string; a: string; aLabel: string; b: string; bLabel: string; gb: number; cost: number; azs: Set<string> }>();
  for (const o of x.obs) {
    const c = o.charge;
    if (c.direction !== "inter-az" || c.natId || c.peerKey.startsWith("subnet-")) continue;
    const [a, b] = [o.eni.resourceId, c.peerKey].sort();
    const k = `${o.eni.region}|${a}|${b}`;
    const self = `${o.eni.resourceType} ${o.eni.resourceId}`;
    const g = chat.get(k) ?? { region: o.eni.region, a, aLabel: a === o.eni.resourceId ? self : c.peerLabel, b, bLabel: b === o.eni.resourceId ? self : c.peerLabel, gb: 0, cost: 0, azs: new Set() };
    g.gb += c.bytes / GB;
    g.cost += x.costOf(o);
    if (o.eni.az) g.azs.add(o.eni.az);
    chat.set(k, g);
  }
  const chatter = [...chat.values()].filter((g) => m(g.cost) >= MIN_CHATTER_SAVING).sort((p, q) => q.cost - p.cost).slice(0, 10);
  for (const g of chatter) {
    out.push(
      opp({
        id: `netflow-xaz-${g.region}-${g.a}-${g.b}`.replace(/[^A-Za-z0-9._:/-]/g, "_"),
        resourceId: g.a,
        type: "network-flow",
        region: g.region,
        accountId: x.accountId,
        current: m(g.cost),
        saving: m(g.cost),
        currency: x.currency,
        confidence: 0.5,
        risk: "medium",
        effort: "days",
        days: x.days,
        basis: `${gbStr(g.gb)} GB of inter-AZ traffic between the two resources in ${x.days} days (both directions, both sides' charges), priced at the billed inter-AZ rate and scaled to a month. Assumes the traffic can be kept within one AZ.`,
        evidence: `${g.aLabel} ↔ ${g.bLabel} exchange traffic across AZs (${[...g.azs].sort().join(", ")}).`,
        raw: { a: g.a, b: g.b, gb: g.gb, azs: [...g.azs] },
        summary: `Keep ${g.a} ↔ ${g.b} traffic inside one AZ`,
        reasoning: `This pair is among the largest inter-AZ talkers. Zone-aware routing usually removes most of it without giving up multi-AZ resilience: Kubernetes topology-aware routing, reading from a same-AZ replica, Kafka follower fetching (client.rack), or AZ-local service endpoints. Moving everything into one AZ is not recommended.`,
        implementation: `Identify the protocol between ${g.a} and ${g.b} (top talkers table), then enable the zone-aware option for it. Re-check this view after a week to confirm the inter-AZ charge fell.`,
      })
    );
  }
  return out.sort((a, b) => b.economics.estimatedMonthlySaving - a.economics.estimatedMonthlySaving);
}

/** NAT hour rate per Region from NatGateway-Hours bill lines (cost / hours). */
export function natHourRates(lines: { region: string; usageType: string; cost: number; usage: number }[]): Map<string, number> {
  const acc = new Map<string, { cost: number; hours: number }>();
  for (const l of lines) {
    if (!/(^|-)NatGateway-Hours$/.test(l.usageType)) continue;
    const a = acc.get(l.region) ?? { cost: 0, hours: 0 };
    a.cost += l.cost;
    a.hours += l.usage;
    acc.set(l.region, a);
  }
  const out = new Map<string, number>();
  for (const [r, a] of acc) if (a.hours > 0 && a.cost > 0) out.set(r, a.cost / a.hours);
  return out;
}

export type { BillLine };
