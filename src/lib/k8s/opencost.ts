/**
 * Read-only OpenCost client: GET /allocation/compute only. No Kubernetes
 * credentials. An optional bearer token (SIGHTLINE_OPENCOST_TOKEN, for an
 * auth proxy in front of OpenCost) is read from the environment, never stored.
 */
import { CostQueryError } from "@/lib/cost-data/types";
import type { K8sCluster, K8sLine } from "./types";

/** Extends CostQueryError so API routes map it to its HTTP status. */
export class OpenCostError extends CostQueryError {
  constructor(message: string, status = 502) {
    super(message, status);
  }
}

export const MAX_RESPONSE_BYTES = 25 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

/** Validate an OpenCost base URL: http(s), no credentials, query or fragment. */
export function validateOpenCostUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw new OpenCostError("OpenCost URL is required", 400);
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new OpenCostError("OpenCost URL is not a valid URL", 400);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new OpenCostError("OpenCost URL must be http or https", 400);
  if (u.username || u.password) throw new OpenCostError("Don't put credentials in the URL; use SIGHTLINE_OPENCOST_TOKEN", 400);
  if (u.search || u.hash) throw new OpenCostError("OpenCost URL must not have a query or fragment", 400);
  return u.toString().replace(/\/+$/, "");
}

/** The allocation request Sightline makes (daily steps, per container, idle included, nothing shared server-side). */
export function allocationUrl(base: string, start: string, end: string): string {
  const p = new URLSearchParams({
    window: `${start}T00:00:00Z,${end}T00:00:00Z`,
    aggregate: "cluster,namespace,controllerKind,controller,pod,container",
    step: "1d",
    accumulate: "false",
    includeIdle: "true",
    shareIdle: "false",
    idleByNode: "false",
  });
  return `${validateOpenCostUrl(base)}/allocation/compute?${p}`;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const optNum = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Normalise OpenCost's `data: [{ name: Allocation }]` (one map per step). */
export function parseAllocationResponse(body: unknown, clusterFallback: string): K8sLine[] {
  const b = body as { code?: number; data?: unknown; message?: string };
  if (!b || typeof b !== "object") throw new OpenCostError("OpenCost returned an unexpected response");
  if (b.code !== undefined && b.code !== 200) throw new OpenCostError(`OpenCost error ${b.code}: ${str(b.message).slice(0, 200)}`);
  const sets = Array.isArray(b.data) ? b.data : [];
  const out: K8sLine[] = [];
  for (const set of sets) {
    if (!set || typeof set !== "object") continue;
    for (const [name, raw] of Object.entries(set as Record<string, unknown>)) {
      const a = (raw ?? {}) as Record<string, unknown>;
      const props = (a.properties ?? {}) as Record<string, unknown>;
      const rawOnly = (a.rawAllocationOnly ?? {}) as Record<string, unknown>;
      const start = str(a.start) || str((a.window as Record<string, unknown> | undefined)?.start);
      const labels: Record<string, string> = {};
      for (const [k, v] of Object.entries((props.labels ?? {}) as Record<string, unknown>)) if (typeof v === "string") labels[k] = v;
      const idle = name.includes("__idle__");
      const unallocated = !idle && name.includes("__unallocated__");
      out.push({
        date: start.slice(0, 10),
        cluster: str(props.cluster) || clusterFallback,
        namespace: idle ? "" : str(props.namespace),
        controllerKind: str(props.controllerKind),
        controller: str(props.controller),
        pod: str(props.pod),
        container: str(props.container),
        node: str(props.node),
        labels,
        idle,
        unallocated,
        minutes: num(a.minutes),
        cpuCost: num(a.cpuCost),
        ramCost: num(a.ramCost),
        gpuCost: num(a.gpuCost),
        pvCost: num(a.pvCost),
        networkCost: num(a.networkCost),
        loadBalancerCost: num(a.loadBalancerCost),
        sharedCost: num(a.sharedCost),
        totalCost: num(a.totalCost),
        cpuCoreRequestAverage: num(a.cpuCoreRequestAverage),
        cpuCoreUsageAverage: num(a.cpuCoreUsageAverage),
        cpuCoreUsageMax: optNum(rawOnly.cpuCoreUsageMax),
        ramByteRequestAverage: num(a.ramByteRequestAverage),
        ramByteUsageAverage: num(a.ramByteUsageAverage),
        ramByteUsageMax: optNum(rawOnly.ramByteUsageMax),
      });
    }
  }
  return out.filter((l) => /^\d{4}-\d{2}-\d{2}$/.test(l.date));
}

export interface FetchDeps {
  fetch: typeof fetch;
  token?: string;
}

/** GET allocations for [start, end). Read-only; bounded by timeout and response size. */
export async function fetchAllocations(cluster: Pick<K8sCluster, "url" | "name">, start: string, end: string, deps: FetchDeps): Promise<K8sLine[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await deps.fetch(allocationUrl(cluster.url, start, end), {
      method: "GET",
      headers: { Accept: "application/json", ...(deps.token ? { Authorization: `Bearer ${deps.token}` } : {}) },
      signal: ctrl.signal,
      redirect: "error",
    });
    if (!res.ok) throw new OpenCostError(`OpenCost returned HTTP ${res.status}`);
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > MAX_RESPONSE_BYTES) throw new OpenCostError("OpenCost response is too large; shorten the date range");
    const text = await res.text();
    if (text.length > MAX_RESPONSE_BYTES) throw new OpenCostError("OpenCost response is too large; shorten the date range");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new OpenCostError("OpenCost returned invalid JSON");
    }
    return parseAllocationResponse(body, cluster.name);
  } catch (e) {
    if (e instanceof OpenCostError) throw e;
    throw new OpenCostError(ctrl.signal.aborted ? "OpenCost did not answer within 20 seconds" : "Could not reach OpenCost");
  } finally {
    clearTimeout(timer);
  }
}
