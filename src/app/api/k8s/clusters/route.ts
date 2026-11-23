import { listClusters, publicCluster, saveCluster } from "@/lib/k8s/config";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/k8s/clusters: connected clusters (OpenCost URLs for admins only). */
export const GET = guarded(async (_request, principal) => {
  const list = await listClusters();
  return { clusters: principal.role === "admin" ? list : list.map(publicCluster) };
}, "Kubernetes clusters");

/** POST /api/k8s/clusters: { name, url, eksClusterName?, accountId?, region?, sharedNamespaces?, nodeTagKey? } (admin). */
export const POST = guarded(async (request, principal) => {
  const c = await saveCluster(await jsonBody(request));
  await audit({ action: "config.k8s-cluster", actor: actorOf(principal), target: c.name, details: { op: "create", id: c.id } });
  return { cluster: c };
}, "Kubernetes clusters");
