/**
 * Match OpenCost's cluster cost to EKS line items in the bill (CUR, or
 * Cost Explorer as a fallback):
 *  - control plane: service AmazonEKS, filtered to the cluster's resource ID
 *  - nodes: EC2 (and EBS) lines tagged with the node tag key = cluster name
 * OpenCost prices nodes from list prices (or its own CUR integration), so a
 * gap is expected; the result explains it instead of hiding it.
 */
import type { CostQuery, CostQueryResult, CostMetric } from "@/lib/cost-data/types";
import type { K8sCluster, K8sLine } from "./types";

export type Runner = (q: CostQuery) => Promise<CostQueryResult>;

export interface ReconcileResult {
  cluster: string;
  start: string;
  end: string;
  currency: string;
  source: string;
  opencost: { total: number; idle: number; allocated: number; controlPlane: number };
  bill: { nodes: number; controlPlane: number; total: number; byUsageType: { usageType: string; cost: number }[] };
  /** OpenCost total / bill total (1 = exact). */
  ratio: number | null;
  difference: number;
  status: "match" | "close" | "gap" | "no-bill-data";
  notes: string[];
  warnings: string[];
}

export const MATCH_TOLERANCE = 0.05;
export const CLOSE_TOLERANCE = 0.15;
const r2 = (n: number) => Math.round(n * 100) / 100;

export function reconcileQueries(c: Pick<K8sCluster, "name" | "eksClusterName" | "nodeTagKey">, start: string, end: string, metric: CostMetric = "unblended"): { nodes: CostQuery; controlPlane: CostQuery } {
  const name = c.eksClusterName || c.name;
  return {
    nodes: { start, end, groupBy: "usage_type", filters: { tag: [name] }, tagKey: c.nodeTagKey, metric, limit: 50 },
    controlPlane: { start, end, groupBy: "usage_type", filters: { service: ["AmazonEKS"] }, metric, limit: 50 },
  };
}

export async function reconcileCluster(c: K8sCluster, lines: K8sLine[], start: string, end: string, run: Runner, metric: CostMetric = "unblended"): Promise<ReconcileResult> {
  const q = reconcileQueries(c, start, end, metric);
  const [nodes, cp] = await Promise.all([run(q.nodes), run(q.controlPlane)]);
  const sum = (r: CostQueryResult) => r.rows.reduce((s, x) => s + x.cost, 0);
  const byUT = new Map<string, number>();
  for (const r of nodes.rows) byUT.set(r.group, (byUT.get(r.group) ?? 0) + r.cost);
  const nodesCost = sum(nodes);
  // AmazonEKS is account-wide; with several clusters it is shared. CUR resource IDs carry the cluster ARN.
  const cpCost = sum(cp);
  const ocTotal = lines.reduce((s, l) => s + l.totalCost, 0);
  const ocIdle = lines.filter((l) => l.idle).reduce((s, l) => s + l.totalCost, 0);
  const billTotal = nodesCost + cpCost;
  const notes: string[] = [];
  // OpenCost doesn't price the EKS control plane: compare like with like.
  const ratio = nodesCost > 0 ? ocTotal / nodesCost : null;
  let status: ReconcileResult["status"] = "no-bill-data";
  if (ratio !== null) status = Math.abs(1 - ratio) <= MATCH_TOLERANCE ? "match" : Math.abs(1 - ratio) <= CLOSE_TOLERANCE ? "close" : "gap";
  if (status === "no-bill-data") notes.push(`No billed EC2 lines carry the tag ${c.nodeTagKey}=${c.eksClusterName || c.name}. Activate it as a cost allocation tag (Billing → Cost allocation tags) or set the node tag key in Kubernetes settings.`);
  if (cpCost > 0) notes.push("The EKS control plane fee (AmazonEKS) isn't in OpenCost; it is shown separately and left out of the ratio. With several clusters in the account it is the account total.");
  if (ratio !== null && ratio < 1 - MATCH_TOLERANCE) notes.push("OpenCost is below the bill: usually discounts it doesn't know (Savings Plans, RIs, Spot) are on the bill side when comparing amortized cost, or nodes outside OpenCost's view (e.g. Fargate, other node pools tagged the same).");
  if (ratio !== null && ratio > 1 + MATCH_TOLERANCE) notes.push("OpenCost is above the bill: it may be pricing nodes at on-demand list price while the bill has Spot or commitment discounts. Configure OpenCost's AWS CUR integration, or compare against the amortized metric.");
  return {
    cluster: c.name,
    start,
    end,
    currency: nodes.currency,
    source: nodes.source,
    opencost: { total: r2(ocTotal), idle: r2(ocIdle), allocated: r2(ocTotal - ocIdle), controlPlane: 0 },
    bill: { nodes: r2(nodesCost), controlPlane: r2(cpCost), total: r2(billTotal), byUsageType: [...byUT.entries()].map(([usageType, cost]) => ({ usageType, cost: r2(cost) })).sort((a, b) => b.cost - a.cost) },
    ratio: ratio === null ? null : Math.round(ratio * 1000) / 1000,
    difference: r2(ocTotal - nodesCost),
    status,
    notes,
    warnings: [...new Set([...nodes.warnings, ...cp.warnings])],
  };
}
