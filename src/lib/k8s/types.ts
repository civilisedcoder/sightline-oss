/**
 * Kubernetes cost (OpenCost) types. Pure; no network or AWS imports.
 *
 * Sightline only reads OpenCost's allocation API over HTTP. It needs no
 * Kubernetes credentials and never writes to the cluster.
 */

/** One allocation (container, per day) normalised from OpenCost. */
export interface K8sLine {
  date: string; // YYYY-MM-DD (window start, UTC)
  cluster: string;
  namespace: string;
  /** "deployment", "statefulset", "daemonset", "job", ... or "" for bare pods. */
  controllerKind: string;
  controller: string;
  pod: string;
  container: string;
  node: string;
  labels: Record<string, string>;
  /** true for OpenCost's __idle__ allocation (provisioned but unrequested node capacity). */
  idle: boolean;
  /** true for OpenCost's __unallocated__ bucket (cost with no pod, e.g. unmounted PVs). */
  unallocated: boolean;
  minutes: number;
  cpuCost: number;
  ramCost: number;
  gpuCost: number;
  pvCost: number;
  networkCost: number;
  loadBalancerCost: number;
  sharedCost: number;
  totalCost: number;
  cpuCoreRequestAverage: number;
  cpuCoreUsageAverage: number;
  cpuCoreUsageMax?: number;
  ramByteRequestAverage: number;
  ramByteUsageAverage: number;
  ramByteUsageMax?: number;
}

export interface K8sCluster {
  id: string;
  name: string;
  /** Base URL of the OpenCost API (port 9003), e.g. http://opencost.opencost.svc:9003. */
  url: string;
  /** EKS cluster name used to match CUR line items (defaults to `name`). */
  eksClusterName?: string;
  accountId?: string;
  region?: string;
  /** Namespaces treated as shared platform cost (split across the others). */
  sharedNamespaces: string[];
  /** CUR tag key that marks the cluster's nodes (EKS managed node groups set eks:cluster-name). */
  nodeTagKey: string;
}

export const K8S_GROUPS = ["cluster", "namespace", "workload", "label", "controller_kind"] as const;
export type K8sGroup = (typeof K8S_GROUPS)[number];
export type IdleMode = "separate" | "share";
export type SharedMode = "separate" | "proportional";

export const IDLE = "(idle)";
export const SHARED = "(shared)";
export const UNALLOCATED_K8S = "(unallocated)";
export const NO_LABEL = "(no label)";
