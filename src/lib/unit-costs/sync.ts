/**
 * Pull a metric's daily values from its source: CloudWatch (in the Sightline
 * role), a Datadog metrics query or Metronome (through a business metric
 * connection). All reads. The daily scheduled job syncs Datadog and Metronome
 * metrics only (CloudWatch stays a manual sync: GetMetricData is billed by AWS).
 */
import { readDoc, updateDoc } from "@/lib/platform/docs";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { fetchCloudWatchDaily, type CwLike } from "./cloudwatch";
import { loadEe } from "@/lib/plugins/ee";
import { MetricConnectionError, MetricImportError, type ImportFetcher } from "./import-error";
import { listMetrics, putPoints } from "./store";
import { metricKind, type Points, type UnitMetric } from "./unit-costs";

export const SYNCABLE_SOURCES = ["cloudwatch", "datadog", "metronome"] as const;
const STATUS_KEY = "metric-import-status";
/** Days re-read by the scheduled sync (Metronome breakdowns and Datadog counts can be revised). */
export const SCHEDULED_SYNC_DAYS = 35;

export interface SyncDeps {
  store?: PlatformStore;
  fetcher?: ImportFetcher;
  cloudwatch?: { credentials?: AwsCredentialProvider; client?: CwLike };
  now?: Date;
}

export interface MetricSyncResult {
  received: number;
  stored: number;
  warnings: string[];
  via: UnitMetric["source"];
  calls?: number;
}

export interface MetricSyncStatus {
  at: string;
  ok: boolean;
  received?: number;
  error?: string;
  warnings?: string[];
}

export const syncStatuses = (store: PlatformStore = getPlatformStore()) => readDoc<Record<string, MetricSyncStatus>>(STATUS_KEY, {}, store);

/** Fetch (no store write). Count metrics never keep negative values. */
export async function fetchMetricPoints(m: UnitMetric, range: { start: string; end: string }, deps: SyncDeps = {}): Promise<{ points: Points; warnings: string[]; calls?: number }> {
  const store = deps.store ?? getPlatformStore();
  let out: { points: Points; warnings: string[]; calls?: number };
  if (m.source === "cloudwatch" && m.cloudwatch) {
    out = { points: await fetchCloudWatchDaily(m.cloudwatch, range, { ...(deps.cloudwatch?.credentials ? { credentials: deps.cloudwatch.credentials } : {}), ...(deps.cloudwatch?.client ? { client: deps.cloudwatch.client } : {}) }), warnings: [] };
  } else if ((m.source === "datadog" && m.datadog) || (m.source === "metronome" && m.metronome)) {
    // Datadog-metrics and Metronome imports are Enterprise (ee/lib/metric-imports).
    const ee = await loadEe();
    if (!ee) throw new MetricConnectionError("Datadog and Metronome metric imports are part of Sightline Enterprise and not included in this build");
    out = await ee.metricImports.fetchPoints(m, range, { store, ...(deps.fetcher ? { fetcher: deps.fetcher } : {}) });
  } else {
    throw new MetricConnectionError("This metric's values come from CSV or the API; there is nothing to sync");
  }
  if (metricKind(m) === "count") {
    const neg = Object.entries(out.points).filter(([, v]) => v < 0);
    if (neg.length) {
      out = { ...out, points: Object.fromEntries(Object.entries(out.points).filter(([, v]) => v >= 0)), warnings: [...out.warnings, `${neg.length} negative day value(s) were dropped: a count metric can't be negative.`] };
    }
  }
  return out;
}

/** Fetch and merge into the stored values; records the outcome for the UI. */
export async function syncMetric(m: UnitMetric, range: { start: string; end: string }, deps: SyncDeps = {}): Promise<MetricSyncResult> {
  const store = deps.store ?? getPlatformStore();
  const at = (deps.now ?? new Date()).toISOString();
  try {
    const r = await fetchMetricPoints(m, range, deps);
    const stored = await putPoints(m.id, r.points, "merge", store);
    const received = Object.keys(r.points).length;
    await setStatus(m.id, { at, ok: true, received, ...(r.warnings.length ? { warnings: r.warnings } : {}) }, store);
    return { received, stored, warnings: r.warnings, via: m.source, ...(r.calls !== undefined ? { calls: r.calls } : {}) };
  } catch (e) {
    if (e instanceof MetricImportError || e instanceof MetricConnectionError) await setStatus(m.id, { at, ok: false, error: e.message }, store);
    throw e;
  }
}

function setStatus(id: string, s: MetricSyncStatus, store: PlatformStore) {
  return updateDoc<Record<string, MetricSyncStatus>, void>(STATUS_KEY, {}, (doc) => ({ doc: { ...doc, [id]: s }, result: undefined }), store);
}

/** Daily job: every Datadog / Metronome metric, last SCHEDULED_SYNC_DAYS days. Never touches AWS. */
export async function syncAllImportMetrics(deps: SyncDeps = {}): Promise<{ synced: number; failed: number; skipped: number; results: { id: string; ok: boolean; received?: number; error?: string }[] }> {
  const store = deps.store ?? getPlatformStore();
  const now = deps.now ?? new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString().slice(0, 10);
  const start = new Date(Date.parse(`${end}T00:00:00Z`) - SCHEDULED_SYNC_DAYS * 86_400_000).toISOString().slice(0, 10);
  const metrics = (await listMetrics(store)).filter((m) => m.source === "datadog" || m.source === "metronome");
  const results: { id: string; ok: boolean; received?: number; error?: string }[] = [];
  for (const m of metrics) {
    try {
      const r = await syncMetric(m, { start, end }, { ...deps, store, now });
      results.push({ id: m.id, ok: true, received: r.received });
    } catch (e) {
      results.push({ id: m.id, ok: false, error: e instanceof Error ? e.message.slice(0, 200) : "sync failed" });
    }
  }
  return { synced: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, skipped: 0, results };
}
