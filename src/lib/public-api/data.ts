/**
 * Allowlisted views and mutators for the public API and MCP server. Internal
 * or sensitive fields (evidence, sealed secrets, validation blobs) never leave
 * through a key. Writes reuse the same parsers as the session UI and are
 * audited as config changes by the calling key. Budget writes are
 * config-only (no live Cost Explorer evaluation via API keys).
 * Dashboard writes reuse parseDashboard/saveDashboard; share links and PDF
 * export stay session/admin-only.
 * Notification writes cover channels and routing rules. Channel secrets
 * (webhook URLs, signing secrets, SMTP passwords) are accepted on write and
 * never returned on read. Digest / rate-limit / dedupe stay admin-UI-only.
 * Writes never send anything (no test sends).
 * Custom provider writes reuse the custom-providers store (same validation as
 * Admin → Custom providers); CSV imports reuse parseFocusCsv + applyImport.
 * Unit metric writes reuse the unit-costs store and parsers (same validation
 * as Allocation → Unit costs). Daily values can be pushed as JSON or CSV;
 * CloudWatch sync stays session-only because it calls AWS.
 * LLM usage and reconciliation are read-only: the same de-duplicated view as
 * LLM → Usage (provider keys are never returned; source errors are).
 */
import { randomUUID } from "crypto";
import { deleteVirtualTag, getVirtualTag, listVirtualTags, saveVirtualTag } from "@/lib/allocation/store";
import type { VirtualTag } from "@/lib/allocation/virtual-tags";
import { createBudget, deleteBudget, getBudget, listBudgets, updateBudget } from "@/lib/budgets/service";
import type { SightlineBudget } from "@/lib/budgets/budgets";
import { audit } from "@/lib/platform/audit";
import { overlayScan as overlayRealised } from "@/lib/plugins/hooks";
import { deleteDashboard, deleteReport, getDashboard, getReport, listDashboards, listReports, saveDashboard, saveReport } from "@/lib/reports/store";
import type { Dashboard, SavedReport } from "@/lib/reports/reports";
import { revokeDashboardShares } from "@/lib/exports/shares";
import { MAX_CHANNELS, MAX_RULES, parseChannel, parseRoutingRule, publicChannel } from "@/lib/notify/channels";
import { loadNotificationConfig } from "@/lib/notify/config";
import type { RoutingRule } from "@/lib/notify/types";
import { getPlatformStore } from "@/lib/platform/store";
import { FocusImportError, MAX_UPLOAD_BYTES, parseFocusCsv } from "@/lib/custom-providers/focus";
import {
  applyImport,
  clearMonth,
  createProvider,
  CustomProviderError,
  deleteProvider,
  getProvider,
  isProviderId,
  listImports,
  listProviders,
  monthChanges,
  updateProvider,
  type CustomProvider,
  type ImportRecord,
} from "@/lib/custom-providers/store";
import { deleteMetric, getMetric, getPoints, listMetrics, putPoints, saveMetric } from "@/lib/unit-costs/store";
import { metricKind, parsePointsCsv, parsePointsJson, type Points, type UnitMetric } from "@/lib/unit-costs/unit-costs";
import { getScanStore } from "@/lib/store";
import { apiActor, ApiHttpError } from "./handler";
import type { ApiKeyRecord, ApiScope } from "./keys";

export async function latestScan() {
  const r = await overlayRealised(await getScanStore().getLatestScan({}));
  if (!r) return { scan: null };
  return {
    scan: {
      scannedAt: r.scannedAt,
      mode: r.mode,
      accountId: r.accountId,
      accountLabel: r.accountLabel,
      scope: r.scope ?? "account",
      regions: r.regions,
      opportunityCount: r.opportunities.length,
      findingCount: r.findings.length,
      potentialMonthlySaving: Math.round(r.opportunities.reduce((s, o) => s + (o.economics.estimatedMonthlySaving || 0), 0) * 100) / 100,
      billingWarning: r.billingWarning,
    },
  };
}

export async function opportunities(q: { limit?: number; minMonthlySaving?: number; status?: string } = {}) {
  const r = await overlayRealised(await getScanStore().getLatestScan({}));
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 50), 1), 500);
  const all = (r?.opportunities ?? [])
    .filter((o) => (q.minMonthlySaving ? o.economics.estimatedMonthlySaving >= q.minMonthlySaving : true))
    .filter((o) => (q.status ? o.status === q.status : true))
    .sort((a, b) => b.economics.estimatedMonthlySaving - a.economics.estimatedMonthlySaving);
  return {
    scannedAt: r?.scannedAt ?? null,
    total: all.length,
    opportunities: all.slice(0, limit).map((o) => ({
      id: o.id,
      checkId: o.checkId,
      status: o.status,
      resource: { id: o.resource.id, type: o.resource.type, accountId: o.resource.accountId, accountName: o.resource.accountName, region: o.resource.region },
      currentMonthlyCost: o.economics.currentMonthlyCost,
      estimatedMonthlySaving: o.economics.estimatedMonthlySaving,
      estimatedAnnualSaving: o.economics.estimatedAnnualSaving,
      currency: o.economics.currency,
      savingUnknown: o.economics.savingUnknown ?? false,
      summary: o.recommendation.summary,
    })),
  };
}

/** Public report shape: no channel IDs (only frequency) so recipients stay private on list/read. */
export function publicReport(r: SavedReport) {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    params: r.params,
    filter: r.filter,
    range: r.range,
    chart: r.chart,
    folder: r.folder,
    forecast: Boolean(r.forecast),
    schedule: r.schedule ? { frequency: r.schedule.frequency, weekday: r.schedule.weekday, dayOfMonth: r.schedule.dayOfMonth, attachPdf: r.schedule.attachPdf !== false } : undefined,
    updatedAt: r.updatedAt,
  };
}

export async function reports() {
  return { reports: (await listReports()).map(publicReport) };
}

export async function reportById(id: string) {
  const r = await getReport(id);
  if (!r) throw new ApiHttpError(404, "Report not found");
  return { report: publicReport(r) };
}

/**
 * Create or update a saved report. Schedule channelIds are accepted (same as
 * the UI) so FinOps-as-code can wire delivery, but they are never returned on
 * read. Send-now and PDF download stay session-only.
 */
export async function writeReport(raw: unknown, key: ApiKeyRecord, id?: string) {
  const r = await saveReport(raw, `apikey:${key.id}`, id);
  await audit({ action: "config.reports", actor: apiActor(key), target: r.name, details: { op: id ? "update" : "create", id: r.id, scheduled: Boolean(r.schedule), via: "api-key" } });
  return { report: publicReport(r) };
}

export async function removeReport(id: string, key: ApiKeyRecord) {
  if (!(await deleteReport(id))) throw new ApiHttpError(404, "Report not found");
  await audit({ action: "config.reports", actor: apiActor(key), target: id, details: { op: "delete", via: "api-key" } });
  return { ok: true };
}

export function publicVirtualTag(v: VirtualTag) {
  return {
    id: v.id,
    key: v.key,
    description: v.description,
    defaultValue: v.defaultValue,
    backfill: v.backfill,
    effectiveFrom: v.effectiveFrom,
    rules: v.rules.map((r) => ({ id: r.id, value: r.value, conditions: r.conditions, ...(r.filter ? { filter: r.filter } : {}) })),
    updatedAt: v.updatedAt,
  };
}

export async function virtualTags() {
  return { virtualTags: (await listVirtualTags()).map(publicVirtualTag) };
}

export async function virtualTagById(id: string) {
  const v = await getVirtualTag(id);
  if (!v) throw new ApiHttpError(404, "Virtual tag not found");
  return { virtualTag: publicVirtualTag(v) };
}

export async function writeVirtualTag(raw: unknown, key: ApiKeyRecord, id?: string) {
  const v = await saveVirtualTag(raw, `apikey:${key.id}`, id);
  await audit({ action: "config.virtual-tags", actor: apiActor(key), target: v.key, details: { op: id ? "update" : "create", id: v.id, rules: v.rules.length, via: "api-key" } });
  return { virtualTag: publicVirtualTag(v) };
}

export async function removeVirtualTag(id: string, key: ApiKeyRecord) {
  if (!(await getVirtualTag(id))) throw new ApiHttpError(404, "Virtual tag not found");
  try {
    await deleteVirtualTag(id);
  } catch (err) {
    // Used-by-policy and similar validation stay 400; missing after check is unlikely.
    throw err;
  }
  await audit({ action: "config.virtual-tags", actor: apiActor(key), target: id, details: { op: "delete", via: "api-key" } });
  return { ok: true };
}


/** Public budget shape: config only (no live Cost Explorer evaluation). */
export function publicBudget(b: SightlineBudget) {
  return {
    id: b.id,
    name: b.name,
    amount: b.amount,
    alertPercent: b.alertPercent,
    scope: b.scope,
    createdAt: b.createdAt,
  };
}

export async function budgets() {
  return { budgets: (await listBudgets(getScanStore())).map(publicBudget) };
}

export async function budgetById(id: string) {
  const b = await getBudget(getScanStore(), id);
  if (!b) throw new ApiHttpError(404, "Budget not found");
  return { budget: publicBudget(b) };
}

/**
 * Create or update a Sightline budget. Config CRUD only — never evaluates
 * against live Cost Explorer (that stays on the session UI).
 */
export async function writeBudget(raw: unknown, key: ApiKeyRecord, id?: string) {
  const store = getScanStore();
  const b = id ? await updateBudget(store, id, raw) : await createBudget(store, raw);
  if (!b) throw new ApiHttpError(404, "Budget not found");
  await audit({ action: "config.budgets", actor: apiActor(key), target: b.name, details: { op: id ? "update" : "create", id: b.id, via: "api-key" } });
  return { budget: publicBudget(b) };
}

export async function removeBudget(id: string, key: ApiKeyRecord) {
  if (!(await deleteBudget(getScanStore(), id))) throw new ApiHttpError(404, "Budget not found");
  await audit({ action: "config.budgets", actor: apiActor(key), target: id, details: { op: "delete", via: "api-key" } });
  return { ok: true };
}


/** Public dashboard shape: widgets only (no share links / PDF). */
export function publicDashboard(d: Dashboard) {
  return {
    id: d.id,
    name: d.name,
    widgets: d.widgets,
    updatedAt: d.updatedAt,
  };
}

export async function dashboards() {
  return { dashboards: (await listDashboards()).map(publicDashboard) };
}

export async function dashboardById(id: string) {
  const d = await getDashboard(id);
  if (!d) throw new ApiHttpError(404, "Dashboard not found");
  return { dashboard: publicDashboard(d) };
}

/**
 * Create or update a dashboard. Widget refs are validated against known
 * reports / unit-cost metrics / showback policies (same as the UI). Share
 * links and PDF export stay session/admin-only.
 */
export async function writeDashboard(raw: unknown, key: ApiKeyRecord, id?: string) {
  const d = await saveDashboard(raw, `apikey:${key.id}`, id);
  await audit({ action: "config.dashboards", actor: apiActor(key), target: d.name, details: { op: id ? "update" : "create", id: d.id, widgets: d.widgets.length, via: "api-key" } });
  return { dashboard: publicDashboard(d) };
}

export async function removeDashboard(id: string, key: ApiKeyRecord) {
  if (!(await deleteDashboard(id))) throw new ApiHttpError(404, "Dashboard not found");
  // Shares die with the dashboard (same as the session DELETE); no share CRUD via API keys.
  const revoked = await revokeDashboardShares(id, `apikey:${key.id}`);
  await audit({ action: "config.dashboards", actor: apiActor(key), target: id, details: { op: "delete", sharesRevoked: revoked, via: "api-key" } });
  return { ok: true };
}

/** Public channel shape: secrets (URLs, signing secrets, SMTP passwords) never returned. Email non-secret fields are included when kind is email. */
export async function notificationChannels() {
  return { channels: (await loadNotificationConfig()).channels.map(publicChannel) };
}

export async function notificationChannelById(id: string) {
  const c = (await loadNotificationConfig()).channels.find((x) => x.id === id);
  if (!c) throw new ApiHttpError(404, "Notification channel not found");
  return { channel: publicChannel(c) };
}

/**
 * Create or update a notification channel. Secrets (url, signingSecret,
 * email.smtp.password) are write-only: accepted here, sealed at rest, never
 * returned. Omitted secrets on update keep the stored sealed value. Never
 * sends a test message. Digest / rate limits / rules are untouched.
 */
export async function writeNotificationChannel(raw: unknown, key: ApiKeyRecord, id?: string) {
  const cfg = await loadNotificationConfig();
  const idx = id ? cfg.channels.findIndex((x) => x.id === id) : -1;
  if (id && idx < 0) throw new ApiHttpError(404, "Notification channel not found");
  if (!id && cfg.channels.length >= MAX_CHANNELS) throw new ApiHttpError(400, `At most ${MAX_CHANNELS} channels`);
  const prev = id ? cfg.channels[idx] : undefined;
  // Ids are server-assigned on create; any client-supplied id is ignored.
  const channel = await parseChannel(raw, prev, { id: id ?? randomUUID() });
  const channels = id ? cfg.channels.map((x, i) => (i === idx ? channel : x)) : [...cfg.channels, channel];
  await getPlatformStore().putConfig("notifications", { ...cfg, channels });
  await audit({ action: "config.notifications", actor: apiActor(key), target: channel.name, details: { op: id ? "update" : "create", id: channel.id, kind: channel.kind, via: "api-key" } });
  return { channel: publicChannel(channel) };
}

/**
 * Delete a channel. Refused while any routing rule or the weekly digest still
 * references it (rules and digest stay intact). Never sends anything.
 */
export async function removeNotificationChannel(id: string, key: ApiKeyRecord) {
  const cfg = await loadNotificationConfig();
  if (!cfg.channels.some((x) => x.id === id)) throw new ApiHttpError(404, "Notification channel not found");
  const ruleHit = cfg.rules.find((r) => r.channelIds.includes(id));
  if (ruleHit) throw new ApiHttpError(400, `Channel is still used by a routing rule (${ruleHit.event}); remove it from rules first`);
  if (cfg.digest.channelIds.includes(id)) throw new ApiHttpError(400, "Channel is still used by the weekly digest; remove it in Admin → Notifications first");
  await getPlatformStore().putConfig("notifications", { ...cfg, channels: cfg.channels.filter((x) => x.id !== id) });
  await audit({ action: "config.notifications", actor: apiActor(key), target: id, details: { op: "delete", kind: "channel", via: "api-key" } });
  return { ok: true };
}

export function publicNotificationRule(r: RoutingRule) {
  return { id: r.id, event: r.event, channelIds: r.channelIds, minAmount: r.minAmount ?? null, severities: r.severities ?? [] };
}

export async function notificationRules() {
  return { rules: (await loadNotificationConfig()).rules.map(publicNotificationRule) };
}

export async function notificationRuleById(id: string) {
  const r = (await loadNotificationConfig()).rules.find((x) => x.id === id);
  if (!r) throw new ApiHttpError(404, "Notification rule not found");
  return { rule: publicNotificationRule(r) };
}

/**
 * Create or update a routing rule (event → existing channel ids, optional
 * minAmount / anomaly severities). Strict validation: unknown channel ids are
 * rejected, not dropped. Channels, digest and rate limits are untouched, and
 * nothing is sent (no test sends via API keys).
 */
export async function writeNotificationRule(raw: unknown, key: ApiKeyRecord, id?: string) {
  const cfg = await loadNotificationConfig();
  const idx = id ? cfg.rules.findIndex((x) => x.id === id) : -1;
  if (id && idx < 0) throw new ApiHttpError(404, "Notification rule not found");
  if (!id && cfg.rules.length >= MAX_RULES) throw new ApiHttpError(400, `At most ${MAX_RULES} rules`);
  // Ids are server-assigned on create; any client-supplied id is ignored.
  const rule = parseRoutingRule(raw, new Set(cfg.channels.map((c) => c.id)), { strict: true, id: id ?? randomUUID() });
  const rules = id ? cfg.rules.map((x, i) => (i === idx ? rule : x)) : [...cfg.rules, rule];
  await getPlatformStore().putConfig("notifications", { ...cfg, rules });
  await audit({ action: "config.notifications", actor: apiActor(key), target: rule.event, details: { op: id ? "update" : "create", id: rule.id, channels: rule.channelIds.length, via: "api-key" } });
  return { rule: publicNotificationRule(rule) };
}

export async function removeNotificationRule(id: string, key: ApiKeyRecord) {
  const cfg = await loadNotificationConfig();
  if (!cfg.rules.some((x) => x.id === id)) throw new ApiHttpError(404, "Notification rule not found");
  await getPlatformStore().putConfig("notifications", { ...cfg, rules: cfg.rules.filter((x) => x.id !== id) });
  await audit({ action: "config.notifications", actor: apiActor(key), target: id, details: { op: "delete", via: "api-key" } });
  return { ok: true };
}

/** Public custom provider shape: config plus per-month import summaries (no creator identity, no raw lines). */
export function publicCustomProvider(p: CustomProvider) {
  return {
    id: p.id,
    name: p.name,
    currency: p.currency,
    description: p.description ?? null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    months: Object.fromEntries(
      Object.entries(p.months)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([m, s]) => [m, { lines: s.lines, billed: s.billed, effective: s.effective, importId: s.importId, importedAt: s.importedAt }])
    ),
    // Native connector that fills this provider (CSV imports are refused for it), or null for CSV providers.
    connector: p.connector ? { kind: p.connector.kind, connectionId: p.connector.connectionId, site: p.connector.site } : null,
    excludedFromCosts: Boolean(p.excludeFromCosts),
  };
}

/** Map custom-provider module errors to API errors (CSV problems are 422 with line-numbered detail). */
export async function cp<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof FocusImportError) throw new ApiHttpError(422, e.message, e.errors);
    if (e instanceof CustomProviderError) throw new ApiHttpError(e.status, e.message);
    throw e;
  }
}

async function mustProvider(id: string): Promise<CustomProvider> {
  const p = isProviderId(id) ? await getProvider(id) : undefined;
  if (!p) throw new ApiHttpError(404, "Custom provider not found");
  return p;
}

export async function customProviders() {
  return { providers: (await listProviders()).map(publicCustomProvider) };
}

export async function customProviderById(id: string) {
  return { provider: publicCustomProvider(await mustProvider(id)) };
}

/**
 * Create or update a custom provider ({ name, currency, description? }).
 * Same validation as the UI: unique name, "AWS" reserved, ISO 4217 currency
 * (locked once data is imported), max 20 providers. Omitted fields keep
 * their stored values on update; description "" clears it.
 */
export async function writeCustomProvider(raw: unknown, key: ApiKeyRecord, id?: string) {
  if (id) await mustProvider(id);
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const p = await cp(() => (id ? updateProvider(id, body) : createProvider(body, `apikey:${key.id}`)));
  await audit({ action: "config.custom-providers", actor: apiActor(key), target: p.name, details: { op: id ? "update" : "create", id: p.id, currency: p.currency, via: "api-key" } });
  return { provider: publicCustomProvider(p) };
}

/** Delete a custom provider and all of its imported cost data. */
export async function removeCustomProvider(id: string, key: ApiKeyRecord) {
  const months = isProviderId(id) ? await cp(() => deleteProvider(id)) : null;
  if (!months) throw new ApiHttpError(404, "Custom provider not found");
  await audit({ action: "config.custom-providers", actor: apiActor(key), target: id, details: { op: "delete", monthsCleared: months.length, via: "api-key" } });
  return { ok: true, monthsCleared: months.length };
}

/** Import record without the uploader's identity. */
const publicImport = ({ by: _by, ...rec }: ImportRecord) => (void _by, rec);

export async function customProviderImports(id: string) {
  await mustProvider(id);
  return { imports: (await listImports(id)).map(publicImport) };
}

/**
 * Import a FOCUS 1.x CSV (same parser as the UI upload). The whole file is
 * validated first; any error stores nothing (422 with line numbers).
 * dryRun returns the preview only. Re-imports replace only the months in the
 * file, and a byte-identical re-import is a no-op ("unchanged").
 */
export async function importCustomProviderCsv(id: string, text: string, opts: { dryRun?: boolean; spread?: boolean }, key: ApiKeyRecord) {
  const p = await mustProvider(id);
  if (typeof text !== "string" || !text.trim()) throw new ApiHttpError(400, "CSV body is required");
  if (Buffer.byteLength(text, "utf8") > MAX_UPLOAD_BYTES) throw new ApiHttpError(413, `Upload is too large (${MAX_UPLOAD_BYTES / 1_000_000} MB max)`);
  return cp(async () => {
    const parsed = parseFocusCsv(text, p, { spread: opts.spread ?? true });
    const { lines: _lines, ...preview } = parsed;
    void _lines;
    if (opts.dryRun) return { dryRun: true, preview, changes: monthChanges(p, parsed.months) };
    const rec = await applyImport(id, parsed, `apikey:${key.id}`);
    await audit({
      action: "custom.import",
      actor: apiActor(key),
      target: p.name,
      details: { id, importId: rec.id, outcome: rec.outcome, rows: rec.rows, months: rec.months.join(","), billed: rec.billed, sha256: rec.sha256.slice(0, 16), via: "api-key" },
    });
    return { import: publicImport(rec), preview };
  });
}

/** Clear one month (YYYY-MM) of imported data without touching the others. */
export async function clearCustomProviderMonth(id: string, month: string, key: ApiKeyRecord) {
  await mustProvider(id);
  const ok = await cp(() => clearMonth(id, month));
  if (!ok) throw new ApiHttpError(404, "No data for that month");
  await audit({ action: "custom.import", actor: apiActor(key), target: id, details: { op: "clear-month", month, via: "api-key" } });
  return { ok: true };
}

/** Public unit metric shape: definition plus a points summary (no editor identity). */
export function publicUnitMetric(m: UnitMetric, points: Points) {
  const dates = Object.keys(points).sort();
  return {
    id: m.id,
    name: m.name,
    unit: m.unit,
    kind: metricKind(m),
    currency: m.currency ?? null,
    source: m.source,
    cloudwatch: m.cloudwatch ?? null,
    datadog: m.datadog ?? null,
    metronome: m.metronome ? { connectionId: m.metronome.connectionId, measure: m.metronome.measure, billableMetricId: m.metronome.billableMetricId ?? null, customerIds: m.metronome.customerIds ?? [] } : null,
    scope: { filters: m.scope.filters, tagKey: m.scope.tagKey ?? null, vtagId: m.scope.vtagId ?? null },
    updatedAt: m.updatedAt,
    points: { count: dates.length, firstDate: dates[0] ?? null, lastDate: dates.at(-1) ?? null },
  };
}

async function mustMetric(id: string): Promise<UnitMetric> {
  const m = await getMetric(id);
  if (!m) throw new ApiHttpError(404, "Unit metric not found");
  return m;
}

export async function unitMetrics() {
  const list = await listMetrics();
  return { metrics: await Promise.all(list.map(async (m) => publicUnitMetric(m, await getPoints(m.id)))) };
}

export async function unitMetricById(id: string) {
  const m = await mustMetric(id);
  return { metric: publicUnitMetric(m, await getPoints(id)) };
}

/**
 * Create or replace a unit metric ({ name, unit, source: csv|api|cloudwatch,
 * cloudwatch?, scope: { filters, tagKey?, vtagId? } }). PUT is a full replace;
 * ids are server-assigned. Max 50 metrics. Never calls AWS.
 */
export async function writeUnitMetric(raw: unknown, key: ApiKeyRecord, id?: string) {
  const m = await saveMetric(raw, `apikey:${key.id}`, id);
  await audit({ action: "config.unit-metrics", actor: apiActor(key), target: m.name, details: { op: id ? "update" : "create", id: m.id, source: m.source, via: "api-key" } });
  return { metric: publicUnitMetric(m, id ? await getPoints(m.id) : {}) };
}

/** Delete a unit metric, its stored daily values and any dashboard widgets showing it. */
export async function removeUnitMetric(id: string, key: ApiKeyRecord) {
  if (!(await deleteMetric(id))) throw new ApiHttpError(404, "Unit metric not found");
  await audit({ action: "config.unit-metrics", actor: apiActor(key), target: id, details: { op: "delete", via: "api-key" } });
  return { ok: true };
}

export async function unitMetricPoints(id: string) {
  await mustMetric(id);
  const points = await getPoints(id);
  return { points: Object.keys(points).sort().map((date) => ({ date, value: points[date]! })) };
}

export const MAX_POINTS_BODY = 1_000_000;

/**
 * Store daily values (JSON { points: [{ date, value }] } or a "date,value"
 * CSV). merge overwrites matching dates; replace keeps only the new points.
 * The whole payload is validated first; any error stores nothing.
 */
export async function putUnitMetricPoints(id: string, input: { json: unknown } | { csv: string }, mode: string, key: ApiKeyRecord) {
  const m = await mustMetric(id);
  if (mode !== "merge" && mode !== "replace") throw new ApiHttpError(400, "mode must be merge or replace");
  const opts = { allowNegative: metricKind(m) === "revenue" };
  const incoming = "csv" in input ? parsePointsCsv(input.csv, opts) : parsePointsJson(input.json, opts);
  const stored = await putPoints(id, incoming, mode);
  const received = Object.keys(incoming).length;
  await audit({ action: "unit.points", actor: apiActor(key), target: m.name, details: { id, received, stored, mode, via: "csv" in input ? "api-key-csv" : "api-key" } });
  return { received, stored };
}

export async function clearUnitMetricPoints(id: string, key: ApiKeyRecord) {
  await mustMetric(id);
  await putPoints(id, {}, "replace");
  await audit({ action: "unit.points", actor: apiActor(key), target: id, details: { op: "clear", via: "api-key" } });
  return { ok: true };
}

export const SCOPE_FOR = {
  scan: "scans:read",
  opportunities: "opportunities:read",
  iac: "iac:read",
  reports: "reports:read",
  "virtual-tags": "virtual-tags:read",
  budgets: "budgets:read",
  dashboards: "dashboards:read",
  "notification-rules": "notifications:read",
  "notification-channels": "notifications:read",
  "custom-providers": "custom-providers:read",
  "unit-metrics": "unit-metrics:read",
  "llm-usage": "llm-usage:read",
} satisfies Record<string, ApiScope>;
