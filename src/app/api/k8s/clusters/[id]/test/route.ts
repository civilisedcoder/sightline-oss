import { getCluster } from "@/lib/k8s/config";
import { loadLines } from "@/lib/k8s/service";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, idAfter } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/k8s/clusters/<id>/test: one read-only GET of yesterday's allocations. */
export const POST = guarded(async (request, principal) => {
  const c = await getCluster(idAfter(request, "clusters"));
  if (!c) throw new HttpError(404, "Cluster not found");
  const today = new Date();
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())).toISOString().slice(0, 10);
  const start = new Date(Date.parse(`${end}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  let result: { ok: boolean; allocations?: number; namespaces?: number; error?: string };
  try {
    const lines = await loadLines(c, { start, end }, false);
    result = { ok: true, allocations: lines.length, namespaces: new Set(lines.filter((l) => !l.idle).map((l) => l.namespace)).size };
  } catch (e) {
    result = { ok: false, error: e instanceof Error ? e.message : "Could not reach OpenCost" };
  }
  await audit({ action: "config.k8s-cluster", actor: actorOf(principal), target: c.name, outcome: result.ok ? "ok" : "error", details: { op: "test", id: c.id } });
  return result;
}, "Test OpenCost");
