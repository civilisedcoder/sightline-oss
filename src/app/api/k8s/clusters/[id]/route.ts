import { deleteCluster, saveCluster } from "@/lib/k8s/config";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, idAfter, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = guarded(async (request, principal) => {
  const c = await saveCluster(await jsonBody(request), idAfter(request, "clusters"));
  await audit({ action: "config.k8s-cluster", actor: actorOf(principal), target: c.name, details: { op: "update", id: c.id } });
  return { cluster: c };
}, "Kubernetes clusters");

export const DELETE = guarded(async (request, principal) => {
  const id = idAfter(request, "clusters");
  if (!(await deleteCluster(id))) throw new HttpError(404, "Cluster not found");
  await audit({ action: "config.k8s-cluster", actor: actorOf(principal), target: id, details: { op: "delete" } });
  return { ok: true };
}, "Kubernetes clusters");
