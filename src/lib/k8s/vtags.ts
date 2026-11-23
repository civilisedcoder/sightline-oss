/**
 * Kubernetes allocations as inputs to virtual tags and showback. Each
 * allocation becomes a cost line whose "tags" carry the Kubernetes context:
 *   k8s:cluster, k8s:namespace, k8s:workload, k8s:controller_kind, k8s:label:<key>
 * so ordinary virtual tag rules (dim "tag") can map namespaces and labels to
 * teams, and showback policies on that virtual tag work unchanged.
 */
import { evaluateVirtualTag, type LineAttrs, type VirtualTag } from "@/lib/allocation/virtual-tags";
import { computeShowback, type AllocationPolicy, type ShowbackResult } from "@/lib/allocation/showback";
import { workloadOf } from "./allocation";
import { IDLE, type K8sLine } from "./types";

export const K8S_TAG_PREFIX = "k8s:";
export const K8S_SERVICE = "Kubernetes";

export function k8sAttrs(l: K8sLine, extra: { account?: string; region?: string } = {}): LineAttrs {
  const tags: Record<string, string> = { "k8s:cluster": l.cluster };
  if (l.idle) {
    tags["k8s:namespace"] = IDLE;
  } else {
    tags["k8s:namespace"] = l.namespace;
    tags["k8s:workload"] = workloadOf(l);
    tags["k8s:controller_kind"] = l.controllerKind || "pod";
    for (const [k, v] of Object.entries(l.labels)) tags[`k8s:label:${k}`] = v;
  }
  return { date: l.date, account: extra.account, region: extra.region, service: K8S_SERVICE, usage_type: l.idle ? "K8s:Idle" : "K8s:Allocation", resource_id: l.pod || undefined, tags };
}

/** Cost per virtual tag value over Kubernetes allocations. */
export function k8sVirtualTagTotals(vt: VirtualTag, lines: K8sLine[], extra?: { account?: string; region?: string }): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) {
    const v = evaluateVirtualTag(vt, k8sAttrs(l, extra));
    out.set(v, (out.get(v) ?? 0) + l.totalCost);
  }
  return out;
}

export function k8sShowback(policy: AllocationPolicy, vt: VirtualTag, lines: K8sLine[], ctx: { start: string; end: string; currency: string }, extra?: { account?: string; region?: string }): ShowbackResult {
  if (policy.vtagId !== vt.id) throw new Error("Policy and virtual tag don't match");
  return computeShowback(policy, k8sVirtualTagTotals(vt, lines, extra), ctx);
}
