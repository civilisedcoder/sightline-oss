/**
 * Scheduled jobs: AWS scan, alert evaluation (anomalies, budgets, high-value
 * opportunities) and the weekly digest. Called only by the signed cron
 * endpoint. Jobs never create Jira tickets or change AWS resources.
 *
 * Cost: alerts only query cost data when a routing rule needs it (anomaly
 * rules → up to 6 Cost Explorer/Athena queries + 1 GetAnomalies; budget rules
 * → 1–2 queries per budget). Opportunity alerts reuse the latest stored scan.
 */
import { fetchAwsAnomalies } from "@/lib/anomalies/aws";
import { parseAnomalyRequest, runAnomalyScan, type AnomalyResult } from "@/lib/anomalies/service";
import { evaluateBudgets, listBudgets } from "@/lib/budgets/service";
import { queryCosts } from "@/lib/cost-data";
import { costContext } from "@/lib/cost-data/service";
import { audit } from "@/lib/platform/audit";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { loadNotificationConfig } from "@/lib/notify/config";
import { dispatch, type DispatchSummary } from "@/lib/notify/dispatch";
import { anomalyEvents, budgetEvents, digestEvent, opportunityEvents } from "@/lib/notify/events";
import type { SendDeps } from "@/lib/notify/send";
import type { NotifyEvent } from "@/lib/notify/types";
import { defaultSetupDeps, moduleScanOptions } from "@/lib/setup/service";
import { getScanStore, type ScanStore } from "@/lib/store";
import type { CronJob } from "./cron-token";
import type { QueryRunner } from "@/lib/allocation/service";
import { runScheduledReports } from "@/lib/reports/send";
import { overlayScan as overlayRealised } from "@/lib/plugins/hooks";
import { loadEe } from "@/lib/plugins/ee";
import type { EePlugin } from "@/lib/plugins/contract";
import { syncAllImportMetrics } from "@/lib/unit-costs/sync";
import type { EeFeature } from "@/lib/licensing/features";
import { enabledFeatures } from "@/lib/licensing/gate";
import { pricingConfig } from "@/lib/pricing/config";
import { runPricingSync } from "@/lib/pricing/sync";
import { runUpdateCheck, updateConfig } from "@/lib/updates/check";
import { editionInfo } from "@/lib/version";

const NOT_IN_BUILD = "not included in this build (Sightline Enterprise)";
type SaasSyncResult = Awaited<ReturnType<EePlugin["jobs"]["saasSync"]>>;

export interface JobDeps {
  scanStore: ScanStore;
  platform: PlatformStore;
  send: SendDeps;
  now: Date;
  base: string;
  scan?: () => Promise<{ runId: string }>;
  anomalies?: () => Promise<Pick<AnomalyResult, "sightline" | "aws">>;
  /** Cost query runner for scheduled reports (default: live CUR / Cost Explorer). */
  costs?: QueryRunner;
  /** Post-merge IaC savings verification (default: live CUR / Cost Explorer, skipped when idle). */
  verify?: () => Promise<unknown>;
  /** IaC PR state refresh (default: read-only host calls, skipped when idle). */
  refresh?: () => Promise<unknown>;
  /** Native SaaS cost sync (default: read-only Datadog / Snowflake / MongoDB Atlas / Databricks / Confluent Cloud / Redis Cloud / New Relic calls, skipped with no connections). */
  /** Licensed enterprise features (default: from the licence key). Unlicensed ee jobs are skipped. */
  features?: ReadonlySet<EeFeature>;
  saasSync?: () => Promise<SaasSyncResult>;
  /** Business metric imports (default: read-only Datadog metrics / Metronome calls, skipped with no such metrics). */
  metricSync?: () => Promise<Awaited<ReturnType<typeof syncAllImportMetrics>>>;
  /** Price sync (default: the real AWS Price List + feed sync). */
  pricingSync?: () => Promise<import("@/lib/pricing/store").SyncRun>;
}

export interface JobResult {
  job: CronJob;
  ok: boolean;
  scan?: { runId: string } | { error: string };
  alerts?: DispatchSummary & { events: number };
  digest?: (DispatchSummary & { events: number }) | { skipped: string };
  reports?: Awaited<ReturnType<typeof runScheduledReports>>;
  verification?: unknown;
  prRefresh?: unknown;
  saas?: SaasSyncResult | { error: string } | { skipped: string };
  metricImports?: Awaited<ReturnType<typeof syncAllImportMetrics>> | { error: string } | { skipped: string };
  pricing?: { status: string; activeVersion: string | null; skus: number } | { skipped: string };
  updates?: { latest: string | null; updateAvailable: boolean; error?: string } | { skipped: string };
}

async function liveAnomalies(store: ScanStore) {
  const ctx = await costContext(store, false);
  const req = parseAnomalyRequest(new URLSearchParams({ days: "2" }));
  return runAnomalyScan(req, {
    hasCur: Boolean(ctx.deps && "cur" in ctx.deps && ctx.deps.cur),
    query: (q) => queryCosts(q, ctx.deps),
    awsAnomalies: (s, e) => fetchAwsAnomalies({ start: s, end: e, credentials: ctx.credentials }),
  });
}

async function liveRunner(store: ScanStore): Promise<QueryRunner> {
  const ctx = await costContext(store, false);
  return (q) => queryCosts(q, ctx.deps);
}

async function budgetData(store: ScanStore) {
  const budgets = await listBudgets(store);
  if (!budgets.length) return { budgets, evaluations: [] };
  const ctx = await costContext(store, false);
  return { budgets, ...(await evaluateBudgets(budgets, ctx.deps)) };
}

export async function runAlerts(d: JobDeps): Promise<DispatchSummary & { events: number }> {
  const cfg = await loadNotificationConfig(d.platform);
  const wants = new Set(cfg.rules.map((r) => r.event));
  const events: NotifyEvent[] = [];
  if (wants.has("anomaly")) events.push(...anomalyEvents(await (d.anomalies ?? (() => liveAnomalies(d.scanStore)))(), d.base));
  if (wants.has("budget.threshold") || wants.has("budget.forecast-over") || wants.has("budget.over")) {
    const b = await budgetData(d.scanStore);
    events.push(...budgetEvents(b.budgets, b.evaluations, d.base));
  }
  const oppRules = cfg.rules.filter((r) => r.event === "opportunity.high-value");
  if (oppRules.length) {
    const latest = await overlayRealised(await d.scanStore.getLatestScan({ module: "aws" }), d.platform);
    const min = Math.min(...oppRules.map((r) => r.minAmount ?? 100));
    events.push(...opportunityEvents(latest?.opportunities ?? [], min, d.base));
  }
  const summary = await dispatch(events, cfg, { ...d.send, store: d.platform, now: d.now });
  return { ...summary, events: events.length };
}

export async function runDigest(d: JobDeps, force = false): Promise<(DispatchSummary & { events: number }) | { skipped: string }> {
  const cfg = await loadNotificationConfig(d.platform);
  if (!cfg.digest.enabled) return { skipped: "digest disabled" };
  const weekday = d.now.getUTCDay() || 7;
  if (!force && weekday !== cfg.digest.weekday) return { skipped: `not digest day (${cfg.digest.weekday})` };
  const latest = await overlayRealised(await d.scanStore.getLatestScan({ module: "aws" }), d.platform);
  const b = await budgetData(d.scanStore).catch(() => ({ budgets: [], evaluations: [] }));
  const anomalies = await (d.anomalies ?? (() => liveAnomalies(d.scanStore)))().catch(() => null);
  const e = digestEvent({ now: d.now, base: d.base, currency: latest?.opportunities[0]?.economics.currency ?? "USD", opportunities: latest?.opportunities ?? [], budgets: b.budgets, evaluations: b.evaluations, anomalies });
  const summary = await dispatch([e], cfg, { ...d.send, store: d.platform, now: d.now });
  return { ...summary, events: 1 };
}

export async function runJob(job: CronJob, d: JobDeps): Promise<JobResult> {
  const r: JobResult = { job, ok: true };
  const features = d.features ?? (await enabledFeatures());
  const UNLICENSED = { skipped: "needs a Sightline Enterprise licence" };
  if (job === "scan" || job === "all") {
    try {
      r.scan = d.scan ? await d.scan() : { runId: (await defaultSetupDeps.scan(await moduleScanOptions(d.scanStore, "aws"), d.scanStore)).scanRun.id };
    } catch (err) {
      r.ok = false;
      r.scan = { error: err instanceof Error ? err.message.slice(0, 200) : "scan failed" };
    }
  }
  if (job === "alerts" || job === "all") {
    try {
      r.alerts = await runAlerts(d);
    } catch (err) {
      r.ok = false;
      console.error("[sightline] scheduled alerts failed:", err instanceof Error ? err.name : "error");
    }
  }
  if (job === "digest" || job === "all") {
    try {
      r.digest = await runDigest(d);
    } catch (err) {
      r.ok = false;
      console.error("[sightline] digest failed:", err instanceof Error ? err.name : "error");
    }
    // SaaS bills (Datadog, Snowflake, MongoDB Atlas, Databricks, Confluent Cloud, Redis Cloud, New Relic) sync once a day too, before scheduled reports read them.
    if (!features.has("saas-connectors")) r.saas = UNLICENSED;
    else try {
      r.saas = await (d.saasSync ?? (async () => { const ee = await loadEe(); return ee ? ee.jobs.saasSync({ store: d.platform, now: d.now }) : { synced: 0, failed: 0, skipped: NOT_IN_BUILD }; }))();
      if (r.saas.failed) r.ok = false;
    } catch (err) {
      r.ok = false;
      r.saas = { error: err instanceof Error ? err.message.slice(0, 200) : "SaaS sync failed" };
    }
    // Business metric imports (Datadog metrics queries, Metronome revenue / usage) refresh daily too.
    if (!features.has("saas-connectors")) r.metricImports = UNLICENSED;
    else try {
      r.metricImports = await (d.metricSync ?? (() => syncAllImportMetrics({ store: d.platform, now: d.now })))();
      if (r.metricImports.failed) r.ok = false;
    } catch (err) {
      r.ok = false;
      r.metricImports = { error: err instanceof Error ? err.message.slice(0, 200) : "metric import sync failed" };
    }
    // Scheduled reports ride on the daily digest job (it already runs once a day).
    try {
      let live: Promise<QueryRunner> | undefined;
      const run: QueryRunner = d.costs ?? (async (q) => (await (live ??= liveRunner(d.scanStore)))(q));
      r.reports = await runScheduledReports({ run, store: d.platform, send: d.send, now: d.now, base: d.base });
      if (r.reports.errors) r.ok = false;
    } catch (err) {
      r.ok = false;
      console.error("[sightline] scheduled reports failed:", err instanceof Error ? err.name : "error");
    }
    // IaC savings verification also rides on the daily digest job (no extra schedule).
    if (!features.has("iac-agent")) r.verification = UNLICENSED;
    else try {
      r.verification = await (d.verify ?? (async () => { const ee = await loadEe(); return ee ? ee.jobs.iacVerify({ now: d.now, store: d.platform }) : { skipped: NOT_IN_BUILD }; }))();
    } catch (err) {
      r.ok = false;
      r.verification = { error: err instanceof Error ? err.message.slice(0, 200) : "verification failed" };
    }
  }
  if (job === "iac" || job === "all") {
    // PR merges/closes feed the iac.pr-merged / iac.pr-closed notifications.
    if (!features.has("iac-agent")) r.prRefresh = UNLICENSED;
    else try {
      r.prRefresh = await (d.refresh ?? (async () => { const ee = await loadEe(); return ee ? ee.jobs.iacRefresh(d.platform) : { skipped: NOT_IN_BUILD }; }))();
    } catch (err) {
      r.ok = false;
      r.prRefresh = { error: err instanceof Error ? err.message.slice(0, 200) : "refresh failed" };
    }
  }
  // Price sync (job=pricing only; "all" leaves it to the weekly in-app schedule). ?force is implied:
  // an explicit cron call syncs unless SIGHTLINE_PRICING_SYNC=off. Unchanged offers aren't re-downloaded.
  if (job === "pricing") {
    const cfg = pricingConfig();
    if (cfg.mode === "off") r.pricing = { skipped: "SIGHTLINE_PRICING_SYNC=off" };
    else {
      const run = await (d.pricingSync ?? (() => runPricingSync({ store: d.platform, config: cfg, trigger: "cron" })))();
      r.pricing = { status: run.status, activeVersion: run.activeVersion, skus: run.skus };
      if (run.status === "failed") r.ok = false;
    }
  }
  if (job === "updates") {
    const ucfg = updateConfig((await editionInfo()).build);
    if (!ucfg.enabled) r.updates = { skipped: "SIGHTLINE_UPDATE_CHECK=off" };
    else {
      const u = await runUpdateCheck({ store: d.platform, config: ucfg, now: d.now });
      r.updates = { latest: u.latest?.version ?? null, updateAvailable: u.updateAvailable, ...(u.error ? { error: u.error } : {}) };
    }
  }
  const status = (await d.platform.getConfig<Record<string, unknown>>("schedule-status")) ?? {};
  status[job] = { at: d.now.toISOString(), ok: r.ok, summary: JSON.parse(JSON.stringify({ scan: r.scan, alerts: r.alerts, digest: r.digest, reports: r.reports, verification: r.verification, prRefresh: r.prRefresh, saas: r.saas, pricing: r.pricing, updates: r.updates })) };
  await d.platform.putConfig("schedule-status", status);
  await audit({ action: "cron.run", actor: { sub: "scheduler", via: "cron" }, target: job, outcome: r.ok ? "ok" : "error", details: { sent: (r.alerts?.sent ?? 0) + ((r.digest as DispatchSummary | undefined)?.sent ?? 0) + (r.reports?.sent ?? 0) } }, d.platform, d.now);
  return r;
}

export function defaultJobDeps(base: string): JobDeps {
  return { scanStore: getScanStore(), platform: getPlatformStore(), send: { fetch }, now: new Date(), base };
}
