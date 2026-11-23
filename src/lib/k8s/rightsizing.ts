/**
 * Request-versus-usage rightsizing for Kubernetes workloads, as
 * CostOpportunity items. Deterministic: the saving is the CPU and memory
 * cost OpenCost attributes to requested-but-unused capacity. It is only
 * realised when the cluster autoscaler or Karpenter removes nodes, which the
 * basis says. Sightline recommends; it never edits workloads.
 */
import type { CostOpportunity, CostRisk } from "@/lib/scan-engine/cost-opportunity";
import { workloadOf } from "./allocation";
import type { K8sCluster, K8sLine } from "./types";

export const K8S_RIGHTSIZE_CHECK_ID = "k8s.rightsize-requests";
export const HEADROOM = 1.3;
/** Peak is unknown when only averages are available: size from the average with more headroom. */
export const AVG_ONLY_HEADROOM = 1.8;
export const MIN_CPU_CORES = 0.01;
export const MIN_RAM_BYTES = 32 * 1024 * 1024;
/** Only suggest when usage is below this share of the request. */
export const MAX_UTILISATION = 0.6;
export const MIN_MONTHLY_SAVING = 1;
const DAYS_PER_MONTH = 30.4;

interface Agg {
  key: string;
  cluster: string;
  namespace: string;
  kind: string;
  name: string;
  labels: Record<string, string>;
  minutes: number;
  days: Set<string>;
  cpuCost: number;
  ramCost: number;
  cpuReqMin: number; // core-minutes requested
  cpuUseMin: number;
  ramReqMin: number; // byte-minutes requested
  ramUseMin: number;
  cpuMax?: number;
  ramMax?: number;
  containers: Set<string>;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const fmtCores = (n: number) => (n < 1 ? `${Math.round(n * 1000)}m` : `${r2(n)}`);
const fmtMiB = (b: number) => `${Math.round(b / (1024 * 1024))}Mi`;

export function aggregateWorkloads(lines: K8sLine[]): Agg[] {
  const m = new Map<string, Agg>();
  for (const l of lines) {
    if (l.idle || l.unallocated || !l.namespace) continue;
    const key = `${l.cluster}/${workloadOf(l)}`;
    let a = m.get(key);
    if (!a) {
      a = { key, cluster: l.cluster, namespace: l.namespace, kind: l.controllerKind || "pod", name: l.controller || l.pod, labels: { ...l.labels }, minutes: 0, days: new Set(), cpuCost: 0, ramCost: 0, cpuReqMin: 0, cpuUseMin: 0, ramReqMin: 0, ramUseMin: 0, containers: new Set() };
      m.set(key, a);
    }
    a.minutes += l.minutes;
    a.days.add(l.date);
    a.containers.add(l.container);
    a.cpuCost += l.cpuCost;
    a.ramCost += l.ramCost;
    a.cpuReqMin += l.cpuCoreRequestAverage * l.minutes;
    a.cpuUseMin += l.cpuCoreUsageAverage * l.minutes;
    a.ramReqMin += l.ramByteRequestAverage * l.minutes;
    a.ramUseMin += l.ramByteUsageAverage * l.minutes;
    if (l.cpuCoreUsageMax !== undefined) a.cpuMax = Math.max(a.cpuMax ?? 0, l.cpuCoreUsageMax);
    if (l.ramByteUsageMax !== undefined) a.ramMax = Math.max(a.ramMax ?? 0, l.ramByteUsageMax);
  }
  return [...m.values()];
}

/** Confidence 0.2..0.85 from days of data, peak availability and how steady the workload ran. */
export function confidenceFor(days: number, hasPeak: boolean, coverage: number): number {
  let c = days >= 14 ? 0.8 : days >= 7 ? 0.65 : days >= 3 ? 0.5 : 0.3;
  if (!hasPeak) c -= 0.15;
  if (coverage < 0.5) c -= 0.1;
  return Math.max(0.2, Math.min(0.85, Math.round(c * 100) / 100));
}

export function rightsizingOpportunities(lines: K8sLine[], cluster: Pick<K8sCluster, "accountId" | "region" | "name">, window: { start: string; end: string }, currency = "USD"): CostOpportunity[] {
  const windowDays = Math.max(1, Math.round((Date.parse(window.end) - Date.parse(window.start)) / 86_400_000));
  const out: CostOpportunity[] = [];
  for (const a of aggregateWorkloads(lines)) {
    if (!a.minutes) continue;
    const runDays = a.minutes / 1440;
    const cpuReq = a.cpuReqMin / a.minutes;
    const ramReq = a.ramReqMin / a.minutes;
    const cpuAvg = a.cpuUseMin / a.minutes;
    const ramAvg = a.ramUseMin / a.minutes;
    const hasPeak = a.cpuMax !== undefined && a.ramMax !== undefined;
    const cpuBasis = a.cpuMax ?? cpuAvg * (AVG_ONLY_HEADROOM / HEADROOM);
    const ramBasis = a.ramMax ?? ramAvg * (AVG_ONLY_HEADROOM / HEADROOM);
    const cpuRec = Math.max(MIN_CPU_CORES, cpuBasis * HEADROOM);
    const ramRec = Math.max(MIN_RAM_BYTES, ramBasis * HEADROOM);
    const cpuCut = cpuReq > 0 && cpuAvg / cpuReq < MAX_UTILISATION && cpuRec < cpuReq ? 1 - cpuRec / cpuReq : 0;
    const ramCut = ramReq > 0 && ramAvg / ramReq < MAX_UTILISATION && ramRec < ramReq ? 1 - ramRec / ramReq : 0;
    if (!cpuCut && !ramCut) continue;
    // Monthly cost from the observed window (scaled by the days the workload actually ran).
    const scale = DAYS_PER_MONTH / Math.max(1, Math.min(windowDays, Math.ceil(runDays)));
    const current = (a.cpuCost + a.ramCost) * scale;
    const saving = (a.cpuCost * cpuCut + a.ramCost * ramCut) * scale;
    if (saving < MIN_MONTHLY_SAVING) continue;
    const coverage = Math.min(1, a.days.size / windowDays);
    const confidence = confidenceFor(a.days.size, hasPeak, coverage);
    const risk: CostRisk = ramCut > 0.5 ? "medium" : "low";
    const changes = [
      cpuCut ? `CPU request ${fmtCores(cpuReq)} → ${fmtCores(cpuRec)} (avg use ${fmtCores(cpuAvg)}${a.cpuMax !== undefined ? `, peak ${fmtCores(a.cpuMax)}` : ""})` : "",
      ramCut ? `memory request ${fmtMiB(ramReq)} → ${fmtMiB(ramRec)} (avg use ${fmtMiB(ramAvg)}${a.ramMax !== undefined ? `, peak ${fmtMiB(a.ramMax)}` : ""})` : "",
    ].filter(Boolean);
    out.push({
      id: `k8s-rightsize-${a.key.replace(/[^A-Za-z0-9._-]+/g, "-")}`,
      resource: { id: a.key, type: `Kubernetes::${a.kind}`, accountId: cluster.accountId ?? "", region: cluster.region ?? "", tags: { ...a.labels, "k8s:cluster": a.cluster, "k8s:namespace": a.namespace } },
      economics: {
        currentMonthlyCost: r2(current),
        estimatedMonthlySaving: r2(saving),
        estimatedAnnualSaving: r2(saving * 12),
        savingPercent: current ? r2((saving / current) * 100) : 0,
        currency,
        basis: `OpenCost CPU and RAM cost over ${a.days.size} day(s), scaled to a month, times the share of the request that would be removed. Recommended request = ${hasPeak ? "peak" : `average × ${AVG_ONLY_HEADROOM / HEADROOM} (no peak data)`} usage × ${HEADROOM} headroom. The saving is realised only when the autoscaler (Cluster Autoscaler or Karpenter) packs pods onto fewer nodes.`,
      },
      analysis: { category: "rightsize", confidence, risk, effort: "minutes", lookbackDays: a.days.size },
      evidence: [{ summary: `${a.key}: ${changes.join("; ")}.`, raw: { cpuRequestCores: cpuReq, ...(cpuCut ? { cpuRecommendedCores: cpuRec } : {}), ...(ramCut ? { ramRecommendedBytes: ramRec } : {}), firstSeen: [...a.days].sort()[0], namespace: a.namespace, controllerKind: a.kind, controller: a.name, cluster: a.cluster, cpuUsageAvgCores: cpuAvg, cpuUsageMaxCores: a.cpuMax, ramRequestBytes: ramReq, ramUsageAvgBytes: ramAvg, ramUsageMaxBytes: a.ramMax, containers: [...a.containers].sort(), minutes: a.minutes } }],
      recommendation: {
        summary: `Lower requests for ${a.kind} ${a.namespace}/${a.name}`,
        reasoning: `Usage stayed well below the requested ${[cpuCut ? "CPU" : "", ramCut ? "memory" : ""].filter(Boolean).join(" and ")}. ${changes.join("; ")}.${ramCut > 0.5 ? " Memory cuts above 50% risk OOM kills: roll out gradually and watch restarts." : ""}`,
        implementation: "Change resources.requests in the workload's manifest or Helm values (per container, in proportion), deploy through your normal pipeline, and watch throttling and OOM restarts for a week. Sightline never changes the cluster.",
      },
      checkId: K8S_RIGHTSIZE_CHECK_ID,
      status: "open",
    });
  }
  return out.sort((x, y) => y.economics.estimatedMonthlySaving - x.economics.estimatedMonthlySaving);
}
