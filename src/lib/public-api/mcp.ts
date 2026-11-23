/**
 * A minimal MCP server (Streamable HTTP transport, JSON responses, no
 * sessions) over the public API. Each tool needs the same scope as its REST
 * endpoint; tools/list only shows tools the key may call. Write tools mutate
 * saved reports, virtual tags, budgets, dashboards, notification channels and
 * routing rules, custom providers and their CSV imports, and unit metrics and
 * their daily values (same rules as the REST write API). LLM usage and its
 * cross-source reconciliation are read-only.
 */
import * as data from "./data";
import { ApiHttpError } from "./handler";
import type { ApiKeyRecord } from "./keys";
import { EE_CATALOG, eeFeatureForTool, type EeFeature } from "@/lib/licensing/features";
import type { McpTool } from "@/lib/plugins/contract";
import { loadEe } from "@/lib/plugins/ee";
import { enabledFeatures } from "@/lib/licensing/gate";

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "sightline", title: "Sightline", version: "1.1.0" };

type Tool = McpTool;

export const intArg = (v: unknown, name: string, min: number, max: number) => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new ToolArgError(`${name} must be a number between ${min} and ${max}`);
  return v;
};
export const wordArg = (v: unknown, name: string) => {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || !/^[a-z-]{1,40}$/.test(v)) throw new ToolArgError(`Invalid ${name}`);
  return v;
};
export const idArg = (v: unknown, name: string) => {
  if (typeof v !== "string" || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(v)) throw new ToolArgError(`${name} must be a Sightline id`);
  return v;
};
export class ToolArgError extends Error {}
const DATE_ARG = /^\d{4}-\d{2}-\d{2}$/;
/** start/end/groupBy/dedupe tool args → the REST query string, validated the same way. */
export const usageParams = (a: Record<string, unknown>, withGroup: boolean) => {
  const p = new URLSearchParams();
  for (const k of ["start", "end"] as const) {
    if (a[k] === undefined || a[k] === null || a[k] === "") continue;
    if (typeof a[k] !== "string" || !DATE_ARG.test(a[k] as string)) throw new ToolArgError(`${k} must be YYYY-MM-DD`);
    p.set(k, a[k] as string);
  }
  if (withGroup) {
    if (a.groupBy !== undefined && a.groupBy !== null && a.groupBy !== "") {
      if (typeof a.groupBy !== "string" || !/^[a-z]{1,20}(:[A-Za-z][A-Za-z0-9_.:-]{0,40})?$/.test(a.groupBy)) throw new ToolArgError("Invalid groupBy");
      p.set("groupBy", a.groupBy);
    }
    if (a.dedupe !== undefined && a.dedupe !== null) {
      if (typeof a.dedupe !== "boolean") throw new ToolArgError("dedupe must be true or false");
      p.set("dedupe", a.dedupe ? "1" : "0");
    }
  }
  return p;
};

/** Core tools. Enterprise tools come from the ee plugin (see allTools). */
export const TOOLS: Tool[] = [
  { name: "get_latest_scan", title: "Latest scan", description: "Summary of the most recent AWS scan: when, which account and regions, opportunity count and potential monthly saving.", scope: "scans:read", inputSchema: { type: "object", properties: {}, additionalProperties: false }, run: () => data.latestScan() },
  {
    name: "list_opportunities",
    title: "Cost opportunities",
    description: "Cost-saving opportunities from the latest scan, largest monthly saving first.",
    scope: "opportunities:read",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 500 }, minMonthlySaving: { type: "number", minimum: 0 }, status: { type: "string" } }, additionalProperties: false },
    run: async (a) => data.opportunities({ limit: intArg(a.limit, "limit", 1, 500), minMonthlySaving: intArg(a.minMonthlySaving, "minMonthlySaving", 0, 1e9), status: wordArg(a.status, "status") }),
  },
  { name: "list_reports", title: "Saved reports", description: "Saved cost explorer reports (name, parameters, range). Schedule frequency only; channel IDs are never returned.", scope: "reports:read", inputSchema: { type: "object", properties: {}, additionalProperties: false }, run: () => data.reports() },
  {
    name: "create_report",
    title: "Create report",
    description: "Create a saved cost explorer report. Body matches the UI: name, params (query string without dates, e.g. groupBy=ai_team&filter.provider=OpenAI), range, optional filter (a Sightline filter expression, VQL-compatible, e.g. costs.service = 'AmazonEC2' OR tags.team LIKE 'pay%'), chart/folder/forecast/schedule. Dimensions: service, account, region, usage_type, resource_id, tag, vtag, provider, and AI spend ai_model|ai_developer|ai_team|ai_app|ai_source (reconciled LLM usage).",
    scope: "reports:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { report: { type: "object", description: "Report body (name, params, range, …)." } }, required: ["report"], additionalProperties: false },
    run: (a, key) => data.writeReport(a.report, key),
  },
  {
    name: "update_report",
    title: "Update report",
    description: "Update a saved report by id (full replace of editable fields).",
    scope: "reports:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { id: { type: "string" }, report: { type: "object" } }, required: ["id", "report"], additionalProperties: false },
    run: (a, key) => data.writeReport(a.report, key, idArg(a.id, "id")),
  },
  {
    name: "delete_report",
    title: "Delete report",
    description: "Delete a saved report and its annotations / dashboard widgets.",
    scope: "reports:write",
    readOnly: false,
    destructive: true,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    run: (a, key) => data.removeReport(idArg(a.id, "id"), key),
  },
  { name: "list_virtual_tags", title: "Virtual tags", description: "Virtual tags and their ordered allocation rules.", scope: "virtual-tags:read", inputSchema: { type: "object", properties: {}, additionalProperties: false }, run: () => data.virtualTags() },
  {
    name: "create_virtual_tag",
    title: "Create virtual tag",
    description: "Create a virtual tag with ordered rules (same body as the UI). Condition dims: account, service, region, usage_type, resource_id, tag (with tagKey), provider, and AI spend ai_model|ai_developer|ai_team|ai_app|ai_source. Ops: in, not_in, glob, not_glob. A rule may instead carry filter: one AND group in the Sightline filter language (e.g. costs.service = 'AmazonEC2' AND tags.team LIKE 'pay%').",
    scope: "virtual-tags:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { virtualTag: { type: "object" } }, required: ["virtualTag"], additionalProperties: false },
    run: (a, key) => data.writeVirtualTag(a.virtualTag, key),
  },
  {
    name: "update_virtual_tag",
    title: "Update virtual tag",
    description: "Update a virtual tag by id.",
    scope: "virtual-tags:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { id: { type: "string" }, virtualTag: { type: "object" } }, required: ["id", "virtualTag"], additionalProperties: false },
    run: (a, key) => data.writeVirtualTag(a.virtualTag, key, idArg(a.id, "id")),
  },
  {
    name: "delete_virtual_tag",
    title: "Delete virtual tag",
    description: "Delete a virtual tag (refused if an allocation policy still uses it).",
    scope: "virtual-tags:write",
    readOnly: false,
    destructive: true,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    run: (a, key) => data.removeVirtualTag(idArg(a.id, "id"), key),
  },
  { name: "list_budgets", title: "Budgets", description: "Sightline budgets (name, amount, scope, alert %). Config only — no live Cost Explorer evaluation.", scope: "budgets:read", inputSchema: { type: "object", properties: {}, additionalProperties: false }, run: () => data.budgets() },
  {
    name: "create_budget",
    title: "Create budget",
    description: "Create a Sightline budget. Body matches the UI: name, amount, scope (kind/values/tagKey/vtagId), optional alertPercent. Scope kinds: total, module (aws|llm; llm = Bedrock + reconciled AI vendor spend), service, account, region, tag, vtag, provider, ai (all AI spend, no values), ai_model, ai_developer, ai_team, ai_app, ai_source, filter (scope.expression: a Sightline filter expression, e.g. costs.provider = 'aws' AND tags.team IN ('a','b')).",
    scope: "budgets:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { budget: { type: "object", description: "Budget body (name, amount, scope, …)." } }, required: ["budget"], additionalProperties: false },
    run: (a, key) => data.writeBudget(a.budget, key),
  },
  {
    name: "update_budget",
    title: "Update budget",
    description: "Update a Sightline budget by id (full replace of editable fields).",
    scope: "budgets:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { id: { type: "string" }, budget: { type: "object" } }, required: ["id", "budget"], additionalProperties: false },
    run: (a, key) => data.writeBudget(a.budget, key, idArg(a.id, "id")),
  },
  {
    name: "delete_budget",
    title: "Delete budget",
    description: "Delete a Sightline budget.",
    scope: "budgets:write",
    readOnly: false,
    destructive: true,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    run: (a, key) => data.removeBudget(idArg(a.id, "id"), key),
  },
  { name: "list_dashboards", title: "Dashboards", description: "Dashboards and their widgets (report / unit-cost / showback refs). Config only — no share links or PDF.", scope: "dashboards:read", inputSchema: { type: "object", properties: {}, additionalProperties: false }, run: () => data.dashboards() },
  {
    name: "create_dashboard",
    title: "Create dashboard",
    description: "Create a dashboard. Body matches the UI: name, widgets (0-24 of kind report|unit-cost|showback with known reportId/metricId/policyId).",
    scope: "dashboards:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { dashboard: { type: "object", description: "Dashboard body (name, widgets, …)." } }, required: ["dashboard"], additionalProperties: false },
    run: (a, key) => data.writeDashboard(a.dashboard, key),
  },
  {
    name: "update_dashboard",
    title: "Update dashboard",
    description: "Update a dashboard by id (full replace of editable fields).",
    scope: "dashboards:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { id: { type: "string" }, dashboard: { type: "object" } }, required: ["id", "dashboard"], additionalProperties: false },
    run: (a, key) => data.writeDashboard(a.dashboard, key, idArg(a.id, "id")),
  },
  {
    name: "delete_dashboard",
    title: "Delete dashboard",
    description: "Delete a dashboard (and revoke any share links attached to it).",
    scope: "dashboards:write",
    readOnly: false,
    destructive: true,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    run: (a, key) => data.removeDashboard(idArg(a.id, "id"), key),
  },
  { name: "list_notification_channels", title: "Notification channels", description: "Notification channels (no URLs, signing secrets or SMTP passwords). Email non-secret fields included. Use the ids in notification rules.", scope: "notifications:read", inputSchema: { type: "object", properties: {}, additionalProperties: false }, run: () => data.notificationChannels() },
  {
    name: "create_notification_channel",
    title: "Create notification channel",
    description: "Create a Slack, Teams, email or webhook channel. Secrets (url, signingSecret, email.smtp.password) are write-only and never returned. Never sends a test message.",
    scope: "notifications:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { channel: { type: "object", description: "Channel body (name, kind, enabled?, url?, signingSecret?, email?)." } }, required: ["channel"], additionalProperties: false },
    run: (a, key) => data.writeNotificationChannel(a.channel, key),
  },
  {
    name: "update_notification_channel",
    title: "Update notification channel",
    description: "Update a notification channel by id (full replace of editable fields; omitted secrets keep stored values). Never sends.",
    scope: "notifications:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { id: { type: "string" }, channel: { type: "object" } }, required: ["id", "channel"], additionalProperties: false },
    run: (a, key) => data.writeNotificationChannel(a.channel, key, idArg(a.id, "id")),
  },
  {
    name: "delete_notification_channel",
    title: "Delete notification channel",
    description: "Delete a notification channel. Refused while any routing rule or the weekly digest still references it.",
    scope: "notifications:write",
    readOnly: false,
    destructive: true,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    run: (a, key) => data.removeNotificationChannel(idArg(a.id, "id"), key),
  },
  { name: "list_notification_rules", title: "Notification rules", description: "Notification routing rules (event → channel ids, optional minAmount and anomaly severities).", scope: "notifications:read", inputSchema: { type: "object", properties: {}, additionalProperties: false }, run: () => data.notificationRules() },
  {
    name: "create_notification_rule",
    title: "Create notification rule",
    description: "Route an event (anomaly, budget.threshold, budget.forecast-over, budget.over, opportunity.high-value, iac.pr-opened, iac.pr-merged, iac.pr-closed, iac.saving-verified) to existing channel ids. Never sends anything.",
    scope: "notifications:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { rule: { type: "object", description: "Rule body (event, channelIds, minAmount?, severities?)." } }, required: ["rule"], additionalProperties: false },
    run: (a, key) => data.writeNotificationRule(a.rule, key),
  },
  {
    name: "update_notification_rule",
    title: "Update notification rule",
    description: "Update a notification routing rule by id (full replace).",
    scope: "notifications:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { id: { type: "string" }, rule: { type: "object" } }, required: ["id", "rule"], additionalProperties: false },
    run: (a, key) => data.writeNotificationRule(a.rule, key, idArg(a.id, "id")),
  },
  {
    name: "delete_notification_rule",
    title: "Delete notification rule",
    description: "Delete a notification routing rule. Channels are untouched.",
    scope: "notifications:write",
    readOnly: false,
    destructive: true,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    run: (a, key) => data.removeNotificationRule(idArg(a.id, "id"), key),
  },
  { name: "list_custom_providers", title: "Custom providers", description: "Custom (non-AWS) cost providers such as Datadog, Snowflake, MongoDB Atlas, Databricks, Confluent Cloud, Redis Cloud or New Relic: name, currency, description and per-month import totals.", scope: "custom-providers:read", inputSchema: { type: "object", properties: {}, additionalProperties: false }, run: () => data.customProviders() },
  {
    name: "create_custom_provider",
    title: "Create custom provider",
    description: "Create a custom provider for FOCUS CSV cost imports. Body: name (1-40 chars, unique, not \"AWS\"), currency (ISO 4217, default USD), optional description. Max 20 providers.",
    scope: "custom-providers:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { provider: { type: "object", description: "Provider body (name, currency, description?)." } }, required: ["provider"], additionalProperties: false },
    run: (a, key) => data.writeCustomProvider(a.provider, key),
  },
  {
    name: "update_custom_provider",
    title: "Update custom provider",
    description: "Update a custom provider by id (name, currency, description; omitted fields are kept). Currency can't change once data is imported.",
    scope: "custom-providers:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { id: { type: "string" }, provider: { type: "object" } }, required: ["id", "provider"], additionalProperties: false },
    run: (a, key) => data.writeCustomProvider(a.provider, key, idArg(a.id, "id")),
  },
  {
    name: "delete_custom_provider",
    title: "Delete custom provider",
    description: "Delete a custom provider and all of its imported cost data.",
    scope: "custom-providers:write",
    readOnly: false,
    destructive: true,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    run: (a, key) => data.removeCustomProvider(idArg(a.id, "id"), key),
  },
  {
    name: "import_custom_provider_csv",
    title: "Import custom provider costs",
    description: "Import a FOCUS 1.x CSV (as text) into a custom provider. Replaces the provider's data for every month in the file; dryRun previews without storing. Errors list line numbers and store nothing. MCP requests are capped at 64 KiB; use the REST endpoint for larger files.",
    scope: "custom-providers:write",
    readOnly: false,
    destructive: true,
    inputSchema: { type: "object", properties: { id: { type: "string" }, csv: { type: "string" }, dryRun: { type: "boolean" }, spread: { type: "boolean", description: "Spread multi-day charges evenly over their days (default true)." } }, required: ["id", "csv"], additionalProperties: false },
    run: (a, key) => {
      if (typeof a.csv !== "string") throw new ToolArgError("csv must be a string");
      return data.importCustomProviderCsv(idArg(a.id, "id"), a.csv, { dryRun: a.dryRun === true, spread: a.spread !== false }, key);
    },
  },
  {
    name: "clear_custom_provider_month",
    title: "Clear custom provider month",
    description: "Clear one month (YYYY-MM) of a custom provider's imported data without touching other months.",
    scope: "custom-providers:write",
    readOnly: false,
    destructive: true,
    inputSchema: { type: "object", properties: { id: { type: "string" }, month: { type: "string", pattern: "^\\d{4}-\\d{2}$" } }, required: ["id", "month"], additionalProperties: false },
    run: (a, key) => data.clearCustomProviderMonth(idArg(a.id, "id"), typeof a.month === "string" ? a.month : "", key),
  },
  { name: "list_unit_metrics", title: "Unit metrics", description: "Business metrics: count metrics (orders, active users…) for cost per unit and revenue metrics (money per day, with a currency) for gross margin. Name, unit, kind, currency, source (csv/api/cloudwatch/datadog/metronome), cost scope and a summary of stored daily values.", scope: "unit-metrics:read", inputSchema: { type: "object", properties: {}, additionalProperties: false }, run: () => data.unitMetrics() },
  {
    name: "get_unit_metric_points",
    title: "Unit metric values",
    description: "Stored daily values of one unit metric, oldest first.",
    scope: "unit-metrics:read",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    run: (a) => data.unitMetricPoints(idArg(a.id, "id")),
  },
  {
    name: "create_unit_metric",
    title: "Create unit metric",
    description: "Create a unit metric. Body: name (max 100), unit (singular label, e.g. order; revenue defaults to the currency), kind (count (default) or revenue), currency (ISO code, revenue only), source (csv, api, cloudwatch, datadog or metronome), cloudwatch { region, namespace, metricName, dimensions[{name,value}], stat } when source is cloudwatch, datadog { connectionId, query, rollup (sum|avg|max|min) } when source is datadog, metronome { connectionId, measure (revenue|usage), billableMetricId (usage), customerIds? } when source is metronome, scope { filters { service|account|region|usage_type|resource_id|tag|vtag|provider|ai_model|ai_developer|ai_team|ai_app|ai_source: [values] }, tagKey? (required for a tag filter), vtagId? (required for a vtag filter) }. Max 50 metrics.",
    scope: "unit-metrics:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { metric: { type: "object", description: "Unit metric body." } }, required: ["metric"], additionalProperties: false },
    run: (a, key) => data.writeUnitMetric(a.metric, key),
  },
  {
    name: "update_unit_metric",
    title: "Update unit metric",
    description: "Replace a unit metric's definition by id (full replace; stored daily values are kept).",
    scope: "unit-metrics:write",
    readOnly: false,
    inputSchema: { type: "object", properties: { id: { type: "string" }, metric: { type: "object" } }, required: ["id", "metric"], additionalProperties: false },
    run: (a, key) => data.writeUnitMetric(a.metric, key, idArg(a.id, "id")),
  },
  {
    name: "delete_unit_metric",
    title: "Delete unit metric",
    description: "Delete a unit metric, its stored daily values and any dashboard widgets showing it.",
    scope: "unit-metrics:write",
    readOnly: false,
    destructive: true,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    run: (a, key) => data.removeUnitMetric(idArg(a.id, "id"), key),
  },
  {
    name: "put_unit_metric_points",
    title: "Store unit metric values",
    description: "Store daily values for a unit metric. merge (default) overwrites matching dates; replace keeps only these points. Duplicate dates in one call are summed. Up to 5000 points; any invalid point stores nothing. Never calls AWS (CloudWatch sync stays in the UI).",
    scope: "unit-metrics:write",
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        points: { type: "array", items: { type: "object", properties: { date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, value: { type: "number", description: "Non-negative for count metrics; revenue metrics may be negative (refunds)." } }, required: ["date", "value"] } },
        mode: { type: "string", enum: ["merge", "replace"] },
      },
      required: ["id", "points"],
      additionalProperties: false,
    },
    run: (a, key) => data.putUnitMetricPoints(idArg(a.id, "id"), { json: { points: a.points } }, a.mode === undefined ? "merge" : String(a.mode), key),
  },
  {
    name: "clear_unit_metric_points",
    title: "Clear unit metric values",
    description: "Delete every stored daily value of a unit metric (the definition stays).",
    scope: "unit-metrics:write",
    readOnly: false,
    destructive: true,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
    run: (a, key) => data.clearUnitMetricPoints(idArg(a.id, "id"), key),
  },
];


/** Core tools plus, when this build includes ee/, the Enterprise tools in their listed positions. */
export async function allTools(): Promise<Tool[]> {
  const ee = (await loadEe())?.mcpTools ?? [];
  const out: Tool[] = [];
  for (const t of TOOLS) {
    out.push(t);
    for (const e of ee) if (e.after === t.name) out.push(e);
  }
  for (const e of ee) if (!out.includes(e)) out.push(e);
  return out;
}

type Rpc = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
const err = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const ok = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });

/** Handle one JSON-RPC message. Returns null for notifications (HTTP 202). */
export async function handleMcp(msg: unknown, key: ApiKeyRecord, licensed?: ReadonlySet<EeFeature>): Promise<Record<string, unknown> | null> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return err(null, -32600, "Invalid request");
  const m = msg as Rpc;
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string") return err(m.id, -32600, "Invalid request");
  const isNotification = m.id === undefined;
  if (isNotification) return null;
  if (typeof m.id !== "string" && typeof m.id !== "number") return err(null, -32600, "Invalid id");
  const params = (m.params && typeof m.params === "object" ? m.params : {}) as Record<string, unknown>;
  // Enterprise tools are hidden (and refused) unless the licence covers them.
  const features = licensed ?? (await enabledFeatures());
  const isLicensed = (t: Tool) => {
    const f = eeFeatureForTool(t.name);
    return f === null || features.has(f);
  };
  const tools = await allTools();
  const allowed = tools.filter((t) => isLicensed(t) && key.scopes.includes(t.scope) && (t.alsoNeeds ?? []).every((x) => key.scopes.includes(x)));
  switch (m.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const protocolVersion = MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0];
      return ok(m.id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: "Sightline FinOps data and config. Read tools never change anything. ask_sightline answers natural-language questions from deterministic data (numbers only from tool results) and query_costs runs one cost query (both need costs:read). Write tools (reports, virtual tags, budgets, dashboards, notification channels, notification rules, custom providers and their CSV imports, unit metrics and their daily values) need *:write scopes; they never change AWS, evaluate live Cost Explorer, send notifications (including test sends), or manage share links / PDFs. Channel secrets are write-only and never returned.",
      });
    }
    case "ping":
      return ok(m.id, {});
    case "tools/list":
      return ok(m.id, {
        tools: allowed.map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: {
            readOnlyHint: t.readOnly !== false,
            destructiveHint: Boolean(t.destructive),
            idempotentHint: t.readOnly !== false || Boolean(t.destructive),
            openWorldHint: false,
          },
        })),
      });
    case "tools/call": {
      const name = String(params.name).slice(0, 60);
      const tool = tools.find((t) => t.name === params.name);
      // The licence check comes first, so an unlicensed call gets the same answer whether or not this build includes ee/.
      const needs = eeFeatureForTool(name);
      if (needs && !features.has(needs)) return ok(m.id, { isError: true, content: [{ type: "text", text: `${name} needs a Sightline Enterprise licence (${EE_CATALOG[needs].name}).` }] });
      if (!tool && needs) return ok(m.id, { isError: true, content: [{ type: "text", text: `${name} is a Sightline Enterprise tool and is not included in this build.` }] });
      if (!tool) return err(m.id, -32602, `Unknown tool: ${name}`);
      if (!allowed.includes(tool)) return ok(m.id, { isError: true, content: [{ type: "text", text: `This key lacks the ${[tool.scope, ...(tool.alsoNeeds ?? [])].filter((x) => !key.scopes.includes(x)).join(" and ")} scope.` }] });
      const args = (params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {}) as Record<string, unknown>;
      try {
        const out = await tool.run(args, key);
        return ok(m.id, { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out });
      } catch (e) {
        if (e instanceof ToolArgError) return ok(m.id, { isError: true, content: [{ type: "text", text: e.message }] });
        if (e instanceof ApiHttpError) {
          const text = e.errors?.length ? [e.message, ...e.errors.filter((x) => x !== e.message)].join("\n") : e.message;
          return ok(m.id, { isError: true, content: [{ type: "text", text }] });
        }
        // Config / validation errors (400) surface the message; unexpected ones stay opaque.
        if (e instanceof Error && (e as { configError?: unknown }).configError === true) {
          return ok(m.id, { isError: true, content: [{ type: "text", text: e.message }] });
        }
        console.error("[sightline] MCP tool failed:", e instanceof Error ? e.name : "error");
        return ok(m.id, { isError: true, content: [{ type: "text", text: `${tool.name} failed` }] });
      }
    }
    default:
      return err(m.id, -32601, "Method not found");
  }
}
