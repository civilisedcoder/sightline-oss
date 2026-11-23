import { rightsizingOpportunities } from "@/lib/k8s/rightsizing";
import { loadCluster, loadLines, parseRange } from "@/lib/k8s/service";
import { guarded, isDemoRequest } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/k8s/rightsizing?cluster&start&end&demo=1: request-vs-usage CostOpportunity items. */
export const GET = guarded(async (request) => {
  const params = new URL(request.url).searchParams;
  const demo = isDemoRequest(request);
  const range = parseRange(params);
  const cluster = await loadCluster(params, demo);
  const lines = await loadLines(cluster, range, demo);
  const opportunities = rightsizingOpportunities(lines, cluster, range);
  return { demo, cluster: { id: cluster.id, name: cluster.name }, ...range, opportunities, totalMonthlySaving: Math.round(opportunities.reduce((s, o) => s + o.economics.estimatedMonthlySaving, 0) * 100) / 100 };
}, "Kubernetes rightsizing");
