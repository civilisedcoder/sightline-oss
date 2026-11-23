import { getPolicy, getVirtualTag } from "@/lib/allocation/store";
import { computeK8sCosts, labelKeys } from "@/lib/k8s/allocation";
import { loadCluster, loadLines, parseRange } from "@/lib/k8s/service";
import { K8S_GROUPS, type IdleMode, type K8sGroup, type SharedMode } from "@/lib/k8s/types";
import { k8sShowback, k8sVirtualTagTotals } from "@/lib/k8s/vtags";
import { guarded, HttpError, isDemoRequest } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/k8s/costs?cluster&start&end&groupBy=namespace|workload|label|cluster|controller_kind
 *   &labelKey&idle=separate|share&shared=separate|proportional&vtag=<id>&policy=<id>&demo=1
 */
export const GET = guarded(async (request) => {
  const params = new URL(request.url).searchParams;
  const demo = isDemoRequest(request);
  const range = parseRange(params);
  const cluster = await loadCluster(params, demo);
  const groupBy = (params.get("groupBy") ?? "namespace") as K8sGroup;
  if (!(K8S_GROUPS as readonly string[]).includes(groupBy)) throw new HttpError(400, "Unknown groupBy");
  const idle = (params.get("idle") === "share" ? "share" : "separate") as IdleMode;
  const shared = (params.get("shared") === "proportional" ? "proportional" : "separate") as SharedMode;
  const labelKey = params.get("labelKey") ?? undefined;
  if (groupBy === "label" && !labelKey) throw new HttpError(400, "labelKey is required to group by label");
  const lines = await loadLines(cluster, range, demo);
  const extra = { account: cluster.accountId, region: cluster.region };
  const costs = computeK8sCosts(lines, { groupBy, labelKey, idle, shared, sharedNamespaces: cluster.sharedNamespaces });
  const out: Record<string, unknown> = { cluster: { id: cluster.id, name: cluster.name }, ...range, currency: "USD", demo, labelKeys: labelKeys(lines), sharedNamespaces: cluster.sharedNamespaces, ...costs };
  const vtagId = params.get("vtag");
  if (vtagId) {
    const vt = await getVirtualTag(vtagId);
    if (!vt) throw new HttpError(404, "Virtual tag not found");
    out.virtualTag = { id: vt.id, key: vt.key, values: [...k8sVirtualTagTotals(vt, lines, extra).entries()].map(([value, cost]) => ({ value, cost: Math.round(cost * 100) / 100 })).sort((a, b) => b.cost - a.cost) };
  }
  const policyId = params.get("policy");
  if (policyId) {
    const policy = await getPolicy(policyId);
    if (!policy) throw new HttpError(404, "Allocation policy not found");
    const vt = await getVirtualTag(policy.vtagId);
    if (!vt) throw new HttpError(404, "The policy's virtual tag no longer exists");
    out.showback = k8sShowback(policy, vt, lines, { ...range, currency: "USD" }, extra);
  }
  return out;
}, "Kubernetes costs");
