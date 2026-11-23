/** Server glue for the Kubernetes module: pick a cluster, load allocations (live or demo). */
import { HttpError } from "@/lib/platform/route-helpers";
import { getCluster, listClusters } from "./config";
import { DEMO_CLUSTER, demoK8sLines } from "./demo";
import { fetchAllocations } from "./opencost";
import type { K8sCluster, K8sLine } from "./types";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_DAYS = 31;

export function parseRange(params: URLSearchParams, now = new Date(), defaultDays = 14): { start: string; end: string } {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const end = params.get("end") ?? iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())));
  const start = params.get("start") ?? iso(new Date(Date.parse(`${end}T00:00:00Z`) - defaultDays * 86_400_000));
  if (!DATE_RE.test(start) || !DATE_RE.test(end) || start >= end) throw new HttpError(400, "start and end must be YYYY-MM-DD with start before end");
  if ((Date.parse(end) - Date.parse(start)) / 86_400_000 > MAX_DAYS) throw new HttpError(400, `At most ${MAX_DAYS} days per request`);
  return { start, end };
}

export async function loadCluster(params: URLSearchParams, demo: boolean): Promise<K8sCluster> {
  if (demo) return DEMO_CLUSTER;
  const id = params.get("cluster");
  const c = id ? await getCluster(id) : (await listClusters())[0];
  if (!c) throw new HttpError(id ? 404 : 409, id ? "Cluster not found" : "No cluster connected yet. Add one in Kubernetes → Settings, or try the demo.");
  return c;
}

export async function loadLines(c: K8sCluster, range: { start: string; end: string }, demo: boolean): Promise<K8sLine[]> {
  if (demo) return demoK8sLines(range.start, range.end);
  return fetchAllocations(c, range.start, range.end, { fetch, token: process.env.SIGHTLINE_OPENCOST_TOKEN || undefined });
}
