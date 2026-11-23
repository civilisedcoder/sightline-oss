/**
 * Deterministic demo cluster (no network): 14 days of OpenCost-shaped
 * allocations for "demo-eks", plus a bill-side runner for reconciliation.
 */
import type { CostQuery, CostQueryResult } from "@/lib/cost-data/types";
import type { K8sCluster, K8sLine } from "./types";

export const DEMO_CLUSTER: K8sCluster = {
  id: "demo",
  name: "demo-eks",
  url: "http://opencost.opencost.svc:9003",
  eksClusterName: "demo-eks",
  accountId: "123456789012",
  region: "eu-west-2",
  sharedNamespaces: ["kube-system", "monitoring", "ingress-nginx"],
  nodeTagKey: "eks:cluster-name",
};

const GiB = 1024 ** 3;
interface W {
  ns: string;
  kind: string;
  name: string;
  labels: Record<string, string>;
  pods: number;
  cpuReq: number;
  cpuUse: number;
  cpuMax: number;
  ramReq: number;
  ramUse: number;
  ramMax: number;
  pv?: number;
}
const WORKLOADS: W[] = [
  { ns: "payments", kind: "deployment", name: "payments-api", labels: { team: "payments", app: "payments-api" }, pods: 3, cpuReq: 2, cpuUse: 0.3, cpuMax: 0.6, ramReq: 4 * GiB, ramUse: 1.2 * GiB, ramMax: 1.6 * GiB },
  { ns: "payments", kind: "deployment", name: "ledger-worker", labels: { team: "payments", app: "ledger-worker" }, pods: 2, cpuReq: 1, cpuUse: 0.7, cpuMax: 0.95, ramReq: 2 * GiB, ramUse: 1.5 * GiB, ramMax: 1.9 * GiB },
  { ns: "orders", kind: "deployment", name: "orders-api", labels: { team: "orders", app: "orders-api" }, pods: 2, cpuReq: 1, cpuUse: 0.15, cpuMax: 0.3, ramReq: 2 * GiB, ramUse: 0.5 * GiB, ramMax: 0.7 * GiB },
  { ns: "orders", kind: "statefulset", name: "orders-db", labels: { team: "orders", app: "postgres" }, pods: 1, cpuReq: 2, cpuUse: 1.2, cpuMax: 1.8, ramReq: 8 * GiB, ramUse: 6 * GiB, ramMax: 7 * GiB, pv: 0.33 },
  { ns: "data", kind: "job", name: "nightly-etl", labels: { app: "etl" }, pods: 1, cpuReq: 4, cpuUse: 3.1, cpuMax: 3.9, ramReq: 8 * GiB, ramUse: 5 * GiB, ramMax: 7.5 * GiB },
  { ns: "kube-system", kind: "deployment", name: "coredns", labels: { "k8s-app": "kube-dns" }, pods: 2, cpuReq: 0.1, cpuUse: 0.02, cpuMax: 0.05, ramReq: 0.07 * GiB, ramUse: 0.03 * GiB, ramMax: 0.04 * GiB },
  { ns: "monitoring", kind: "statefulset", name: "prometheus", labels: { app: "prometheus" }, pods: 1, cpuReq: 1, cpuUse: 0.4, cpuMax: 0.7, ramReq: 4 * GiB, ramUse: 2.5 * GiB, ramMax: 3.2 * GiB, pv: 0.13 },
  { ns: "ingress-nginx", kind: "deployment", name: "ingress-nginx-controller", labels: { app: "ingress-nginx" }, pods: 2, cpuReq: 0.5, cpuUse: 0.1, cpuMax: 0.25, ramReq: 0.5 * GiB, ramUse: 0.2 * GiB, ramMax: 0.3 * GiB },
];
/** Blended m6i-style unit prices (USD): per core-hour and per GiB-hour. */
export const CPU_HOUR = 0.031611;
export const RAM_GIB_HOUR = 0.004237;
export const DEMO_IDLE_PER_DAY = 6.5;

const r4 = (n: number) => Math.round(n * 1e4) / 1e4;
const iso = (d: Date) => d.toISOString().slice(0, 10);

export function demoK8sLines(start: string, end: string): K8sLine[] {
  const out: K8sLine[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); t < Date.parse(`${end}T00:00:00Z`); t += 86_400_000) {
    const date = iso(new Date(t));
    const dow = new Date(t).getUTCDay();
    for (const w of WORKLOADS) {
      // The ETL job runs on weekdays only.
      if (w.kind === "job" && (dow === 0 || dow === 6)) continue;
      const hours = w.kind === "job" ? 3 : 24;
      for (let p = 0; p < w.pods; p++) {
        const cpuCost = r4(w.cpuReq * hours * CPU_HOUR);
        const ramCost = r4((w.ramReq / GiB) * hours * RAM_GIB_HOUR);
        const pvCost = r4(w.pv ?? 0);
        const pod = `${w.name}-${w.kind === "statefulset" ? p : `7d9f${p}`}`;
        out.push({
          date, cluster: DEMO_CLUSTER.name, namespace: w.ns, controllerKind: w.kind, controller: w.name, pod, container: w.name, node: `ip-10-0-${p}-1.eu-west-2.compute.internal`,
          labels: w.labels, idle: false, unallocated: false, minutes: hours * 60,
          cpuCost, ramCost, gpuCost: 0, pvCost, networkCost: 0, loadBalancerCost: 0, sharedCost: 0, totalCost: r4(cpuCost + ramCost + pvCost),
          cpuCoreRequestAverage: w.cpuReq, cpuCoreUsageAverage: w.cpuUse, cpuCoreUsageMax: w.cpuMax,
          ramByteRequestAverage: w.ramReq, ramByteUsageAverage: w.ramUse, ramByteUsageMax: w.ramMax,
        });
      }
    }
    out.push({
      date, cluster: DEMO_CLUSTER.name, namespace: "", controllerKind: "", controller: "", pod: "", container: "", node: "", labels: {}, idle: true, unallocated: false, minutes: 1440,
      cpuCost: r4(DEMO_IDLE_PER_DAY * 0.7), ramCost: r4(DEMO_IDLE_PER_DAY * 0.3), gpuCost: 0, pvCost: 0, networkCost: 0, loadBalancerCost: 0, sharedCost: 0, totalCost: DEMO_IDLE_PER_DAY,
      cpuCoreRequestAverage: 0, cpuCoreUsageAverage: 0, ramByteRequestAverage: 0, ramByteUsageAverage: 0,
    });
  }
  return out;
}

/** Demo bill: nodes 6% above OpenCost (EBS root volumes OpenCost doesn't see) plus the $0.10/hour control plane. */
export function demoBillRunner(lines: K8sLine[]): (q: CostQuery) => Promise<CostQueryResult> {
  return async (q) => {
    const dates: string[] = [];
    for (let t = Date.parse(`${q.start}T00:00:00Z`); t < Date.parse(`${q.end}T00:00:00Z`); t += 86_400_000) dates.push(iso(new Date(t)));
    const isCp = q.filters.service?.includes("AmazonEKS");
    const rows = dates.flatMap((date) => {
      if (isCp) return [{ date, group: "EUW2-AmazonEKS-Hours:perCluster", cost: 2.4 }];
      const oc = lines.filter((l) => l.date === date).reduce((s, l) => s + l.totalCost, 0);
      return [
        { date, group: "EUW2-BoxUsage:m6i.xlarge", cost: Math.round(oc * 0.97 * 100) / 100 },
        { date, group: "EUW2-EBS:VolumeUsage.gp3", cost: Math.round(oc * 0.09 * 100) / 100 },
      ];
    });
    const total = rows.reduce((s, r) => s + r.cost, 0);
    const groups = [...new Set(rows.map((r) => r.group))].map((group) => ({ group, total: rows.filter((r) => r.group === group).reduce((s, r) => s + r.cost, 0) }));
    return { source: "fixture", query: q, currency: "USD", rows, groups, total, dates, warnings: [] };
  };
}
