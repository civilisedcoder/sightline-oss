/**
 * Kubernetes cluster connections (platform store document "k8s-clusters").
 * Only the OpenCost URL and matching hints are stored; no tokens. An auth
 * proxy token, if any, comes from SIGHTLINE_OPENCOST_TOKEN at runtime.
 */
import { randomBytes } from "crypto";
import { readDoc, updateDoc } from "@/lib/platform/docs";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { TAG_KEY_RE } from "@/lib/cost-data/validate";
import { OpenCostError, validateOpenCostUrl } from "./opencost";
import type { K8sCluster } from "./types";

const KEY = "k8s-clusters";
export const MAX_CLUSTERS = 20;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const NS_RE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;

export class K8sConfigError extends OpenCostError {
  /** Mapped to 400 by route helpers (see platform/config-error). */
  readonly configError = true;
  constructor(message: string) {
    super(message, 400);
  }
}

export function parseCluster(raw: unknown, existing?: K8sCluster): K8sCluster {
  const r = (raw ?? {}) as Record<string, unknown>;
  const name = typeof r.name === "string" ? r.name.trim() : "";
  if (!NAME_RE.test(name)) throw new K8sConfigError("Cluster name: letters, digits, dot, dash or underscore (max 100)");
  const url = validateOpenCostUrl(r.url);
  const eks = typeof r.eksClusterName === "string" && r.eksClusterName.trim() ? r.eksClusterName.trim() : undefined;
  if (eks && !NAME_RE.test(eks)) throw new K8sConfigError("EKS cluster name is invalid");
  const accountId = typeof r.accountId === "string" && r.accountId.trim() ? r.accountId.trim() : undefined;
  if (accountId && !/^\d{12}$/.test(accountId)) throw new K8sConfigError("Account ID must be 12 digits");
  const region = typeof r.region === "string" && r.region.trim() ? r.region.trim() : undefined;
  if (region && !/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) throw new K8sConfigError("Region is invalid");
  const sharedNamespaces = Array.isArray(r.sharedNamespaces) ? [...new Set(r.sharedNamespaces.map((s) => String(s).trim()).filter(Boolean))] : ["kube-system"];
  if (sharedNamespaces.length > 50 || sharedNamespaces.some((n) => !NS_RE.test(n))) throw new K8sConfigError("Shared namespaces must be valid namespace names (max 50)");
  const nodeTagKey = typeof r.nodeTagKey === "string" && r.nodeTagKey.trim() ? r.nodeTagKey.trim() : "eks:cluster-name";
  if (!TAG_KEY_RE.test(nodeTagKey)) throw new K8sConfigError("Node tag key is invalid");
  return { id: existing?.id ?? randomBytes(6).toString("hex"), name, url, ...(eks ? { eksClusterName: eks } : {}), ...(accountId ? { accountId } : {}), ...(region ? { region } : {}), sharedNamespaces, nodeTagKey };
}

export const listClusters = (store: PlatformStore = getPlatformStore()) => readDoc<K8sCluster[]>(KEY, [], store);
export const getCluster = async (id: string, store: PlatformStore = getPlatformStore()) => (await listClusters(store)).find((c) => c.id === id);

export function saveCluster(raw: unknown, id?: string, store: PlatformStore = getPlatformStore()): Promise<K8sCluster> {
  return updateDoc<K8sCluster[], K8sCluster>(
    KEY,
    [],
    (list) => {
      const existing = id ? list.find((c) => c.id === id) : undefined;
      if (id && !existing) throw new K8sConfigError("Cluster not found");
      const c = parseCluster(raw, existing);
      if (list.some((x) => x.id !== c.id && x.name === c.name)) throw new K8sConfigError("A cluster with this name already exists");
      if (!existing && list.length >= MAX_CLUSTERS) throw new K8sConfigError(`At most ${MAX_CLUSTERS} clusters`);
      return { doc: existing ? list.map((x) => (x.id === c.id ? c : x)) : [...list, c], result: c };
    },
    store
  );
}

export function deleteCluster(id: string, store: PlatformStore = getPlatformStore()): Promise<boolean> {
  return updateDoc<K8sCluster[], boolean>(KEY, [], (list) => ({ doc: list.filter((c) => c.id !== id), result: list.some((c) => c.id === id) }), store);
}

/** What viewers see: no URLs. */
export const publicCluster = (c: K8sCluster) => ({ id: c.id, name: c.name, eksClusterName: c.eksClusterName, region: c.region, sharedNamespaces: c.sharedNamespaces });
