/**
 * Kubernetes cost views: cost per cluster, namespace, workload, label or
 * controller kind, with idle and shared cost either shown as their own rows
 * or spread proportionally. Integer units, largest remainder: rows always sum
 * exactly to the OpenCost total.
 */
import { splitCents } from "@/lib/allocation/showback";
import { IDLE, NO_LABEL, SHARED, UNALLOCATED_K8S, type IdleMode, type K8sGroup, type K8sLine, type SharedMode } from "./types";

export interface K8sCostOptions {
  groupBy: K8sGroup;
  labelKey?: string;
  idle: IdleMode;
  shared: SharedMode;
  sharedNamespaces: string[];
}

export interface K8sCostRow {
  group: string;
  direct: number;
  idle: number;
  shared: number;
  total: number;
  cpuCost: number;
  ramCost: number;
  otherCost: number;
}

export interface K8sCostResult {
  rows: K8sCostRow[];
  daily: { date: string; group: string; cost: number }[];
  total: number;
  idleTotal: number;
  sharedTotal: number;
  /** Idle cost / total cost (0..1): provisioned node capacity nobody requested. */
  idleShare: number;
  reconciled: boolean;
}

export const workloadOf = (l: K8sLine) => (l.controller ? `${l.namespace}/${l.controllerKind || "controller"}/${l.controller}` : `${l.namespace}/pod/${l.pod || "unknown"}`);

export function groupOf(l: K8sLine, o: Pick<K8sCostOptions, "groupBy" | "labelKey">): string {
  if (l.idle) return IDLE;
  if (l.unallocated) return UNALLOCATED_K8S;
  switch (o.groupBy) {
    case "cluster":
      return l.cluster;
    case "namespace":
      return l.namespace || UNALLOCATED_K8S;
    case "workload":
      return workloadOf(l);
    case "controller_kind":
      return l.controllerKind || "pod";
    case "label":
      return l.labels[o.labelKey ?? ""] ?? NO_LABEL;
  }
}

/** Work in integer 1/10,000ths of a currency unit (OpenCost reports to 4+ decimals). */
const U = 10_000;
const c = (n: number) => Math.round(n * U);

export function computeK8sCosts(lines: K8sLine[], o: K8sCostOptions): K8sCostResult {
  if (o.groupBy === "label" && !o.labelKey) throw new Error("labelKey is required to group by label");
  const shared = new Set(o.sharedNamespaces);
  const isShared = (l: K8sLine) => o.shared === "proportional" && !l.idle && !l.unallocated && shared.has(l.namespace);
  const direct = new Map<string, { d: number; cpu: number; ram: number; other: number }>();
  const dailyMap = new Map<string, number>();
  let idleCents = 0;
  let sharedCents = 0;
  let totalCents = 0;
  for (const l of lines) {
    const lc = c(l.totalCost);
    totalCents += lc;
    if (l.idle && o.idle === "share") {
      idleCents += lc;
      continue;
    }
    if (isShared(l)) {
      sharedCents += lc;
      continue;
    }
    const g = o.shared === "separate" && !l.idle && !l.unallocated && shared.has(l.namespace) && o.groupBy !== "namespace" ? SHARED : groupOf(l, o);
    const cur = direct.get(g) ?? { d: 0, cpu: 0, ram: 0, other: 0 };
    cur.d += lc;
    cur.cpu += c(l.cpuCost);
    cur.ram += c(l.ramCost);
    cur.other += lc - c(l.cpuCost) - c(l.ramCost);
    direct.set(g, cur);
    const k = `${l.date}\u0000${g}`;
    dailyMap.set(k, (dailyMap.get(k) ?? 0) + lc);
  }
  // Spread idle, then shared, over the remaining groups in proportion to direct cost.
  const keys = [...direct.keys()].filter((g) => g !== IDLE && g !== UNALLOCATED_K8S);
  const weights = keys.map((g) => Math.max(0, direct.get(g)!.d));
  const idleSplit = new Map<string, number>();
  const sharedSplit = new Map<string, number>();
  if (keys.length) {
    splitCents(idleCents, weights).forEach((v, i) => idleSplit.set(keys[i]!, v));
    splitCents(sharedCents, weights).forEach((v, i) => sharedSplit.set(keys[i]!, v));
  } else {
    if (idleCents) direct.set(IDLE, { d: idleCents, cpu: 0, ram: 0, other: idleCents });
    if (sharedCents) direct.set(SHARED, { d: sharedCents, cpu: 0, ram: 0, other: sharedCents });
  }
  const rows: K8sCostRow[] = [...direct.entries()].map(([group, v]) => {
    const isIdleRow = group === IDLE;
    const i = idleSplit.get(group) ?? 0;
    const s = sharedSplit.get(group) ?? 0;
    return {
      group,
      direct: (isIdleRow ? 0 : v.d) / U,
      idle: (isIdleRow ? v.d : i) / U,
      shared: s / U,
      total: (v.d + i + s) / U,
      cpuCost: v.cpu / U,
      ramCost: v.ram / U,
      otherCost: v.other / U,
    };
  });
  rows.sort((a, b) => b.total - a.total || a.group.localeCompare(b.group));
  const daily = [...dailyMap.entries()].map(([k, v]) => {
    const [date, group] = k.split("\u0000") as [string, string];
    return { date, group, cost: v / U };
  });
  daily.sort((a, b) => a.date.localeCompare(b.date) || a.group.localeCompare(b.group));
  const idleTotal = lines.filter((l) => l.idle).reduce((s, l) => s + c(l.totalCost), 0) / U;
  const sharedTotalAll = lines.filter((l) => !l.idle && !l.unallocated && shared.has(l.namespace)).reduce((s, l) => s + c(l.totalCost), 0) / U;
  const sum = rows.reduce((s, r) => s + Math.round(r.total * U), 0);
  return { rows, daily, total: totalCents / U, idleTotal, sharedTotal: sharedTotalAll, idleShare: totalCents ? idleTotal / (totalCents / U) : 0, reconciled: sum === totalCents };
}

/** Distinct label keys seen (for the group-by picker), most common first. */
export function labelKeys(lines: K8sLine[], max = 50): string[] {
  const n = new Map<string, number>();
  for (const l of lines) for (const k of Object.keys(l.labels)) n.set(k, (n.get(k) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map(([k]) => k);
}
