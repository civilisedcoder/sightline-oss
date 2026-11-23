import { liveRunner } from "@/lib/allocation/service";
import { COST_METRICS, type CostMetric } from "@/lib/cost-data/types";
import { demoBillRunner } from "@/lib/k8s/demo";
import { reconcileCluster } from "@/lib/k8s/reconcile";
import { loadCluster, loadLines, parseRange } from "@/lib/k8s/service";
import { guarded, isDemoRequest } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/k8s/reconcile?cluster&start&end&metric&demo=1: OpenCost total vs EKS line items in CUR / Cost Explorer. */
export const GET = guarded(async (request) => {
  const params = new URL(request.url).searchParams;
  const demo = isDemoRequest(request);
  const range = parseRange(params);
  const cluster = await loadCluster(params, demo);
  const lines = await loadLines(cluster, range, demo);
  const m = params.get("metric");
  const metric: CostMetric = m && (COST_METRICS as readonly string[]).includes(m) ? (m as CostMetric) : "unblended";
  const run = demo ? demoBillRunner(lines) : await liveRunner(false, { awsOnly: true });
  return { demo, metric, ...(await reconcileCluster(cluster, lines, range.start, range.end, run, metric)) };
}, "Kubernetes reconciliation");
