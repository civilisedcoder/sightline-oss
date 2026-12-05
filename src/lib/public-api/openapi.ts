import { eeFeatureForPath } from "@/lib/licensing/features";
import { API_SCOPES } from "./keys";
import { EXAMPLES, exampleKey, OP_SCHEMAS, ref, SCHEMAS, TAGS, tagFor } from "./openapi-schemas";

type Op = {
  path: string;
  method: "get" | "post" | "put" | "delete";
  scope: string | null;
  summary: string;
  params?: { name: string; schema: object; description: string }[];
  body?: boolean;
  /** Request body is a CSV file (text/csv) rather than JSON; with body, either is accepted. */
  csv?: boolean;
  /** Description of the text/csv body (defaults to the FOCUS custom-provider file). */
  csvDescription?: string;
  /** Upload cap for csv bodies in MB (default 10). */
  maxMb?: number;
  status?: number;
};

const limit = { name: "limit", schema: { type: "integer", minimum: 1, maximum: 500 }, description: "Maximum rows to return." };
const state = (d: string) => ({ name: "state", schema: { type: "string" }, description: d });
const dateParam = (name: string, description: string) => ({ name, schema: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, description });
const idParam = { name: "id", schema: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,40}$" }, description: "Resource id." };

/** Every public v1 operation. Tests keep this in step with src/app/api/v1. */
export const V1_OPERATIONS: Op[] = [
  { path: "/api/v1/me", method: "get", scope: null, summary: "The calling key's name, scopes and expiry." },
  {
    path: "/api/v1/version",
    method: "get",
    scope: null,
    summary:
      "The running Sightline version (package version, git commit and build date when the image recorded them), edition (community or enterprise) and licence, whether a newer release is published for this edition (from the cached weekly update check; never sends anything about this install), and the list-price version calculations use (a synced AWS Price List version or the prices bundled with this build). Any valid key.",
  },
  {
    path: "/api/v1/filters/validate",
    method: "post",
    scope: null,
    summary:
      "Validate a Sightline filter expression sent as JSON (VQL-compatible: costs.provider / account_id / service / region / resource_id / usage_type, tags.<key> or tags.name + tags.value, ai.model / developer / team / app / source, vtags['<id>']; =, !=, IN, NOT IN, LIKE, NOT LIKE, IS [NOT] NULL, AND, OR, NOT, parentheses). Body {\"filter\": \"...\"}. 200 returns the canonical form; 400 returns error, position, line and column. Any valid key; reads nothing. The same expressions are accepted as report `filter`, budget scope {kind: \"filter\", expression}, virtual tag rule `filter`, and the cost explorer `filter=` query parameter. See docs/filter-language.md.",
    body: true,
  },
  {
    path: "/api/v1/filters/validate",
    method: "get",
    scope: null,
    summary: "Validate a Sightline filter expression passed as ?filter= (URL-encoded). Same response as the POST form.",
    params: [{ name: "filter", schema: { type: "string", maxLength: 4000 }, description: "The filter expression, e.g. costs.service = 'AmazonEC2' AND tags.env IS NOT NULL." }],
  },
  {
    path: "/api/v1/ask",
    method: "post",
    scope: "costs:read",
    summary:
      "Ask Sightline: answer a natural-language FinOps question from deterministic data. Body {\"question\": \"...\", \"demo\"?: boolean}. The deployment's configured LLM (if any) only plans read-only tool calls (cost_query, ai_spend, top_opportunities, budget_status, anomalies) that Sightline validates and runs; every number in `answer` comes from `results` (others are removed and listed in `figureCheck`). Without an LLM, a built-in parser handles common questions (`mode: rules`). Tools follow the key's scopes: ai_spend also needs llm-usage:read, top_opportunities opportunities:read, budget_status budgets:read. Returns the plan, executed queries, tables and explorer links. Read-only; audited; 20 questions a minute per key. See docs/ask-sightline.md.",
    body: true,
  },
  { path: "/api/v1/scans/latest", method: "get", scope: "scans:read", summary: "The latest scan summary." },
  {
    path: "/api/v1/opportunities",
    method: "get",
    scope: "opportunities:read",
    summary: "Savings opportunities from the latest scan.",
    params: [limit, { name: "minMonthlySaving", schema: { type: "number", minimum: 0 }, description: "Only rows saving at least this much a month in their stored currency; no FX conversion." }, { ...state("Opportunity status filter."), name: "status" }],
  },
  { path: "/api/v1/iac/changes", method: "get", scope: "iac:read", summary: "IaC changes and their pull request state.", params: [limit, state("Change state filter, e.g. open, merged, closed.")] },
  { path: "/api/v1/reports", method: "get", scope: "reports:read", summary: "Saved reports (schedule frequency only; channel IDs are never returned)." },
  { path: "/api/v1/reports", method: "post", scope: "reports:write", summary: "Create a saved cost explorer report.", body: true, status: 201 },
  { path: "/api/v1/reports/[id]", method: "get", scope: "reports:read", summary: "One saved report.", params: [idParam] },
  { path: "/api/v1/reports/[id]", method: "put", scope: "reports:write", summary: "Update a saved report (full replace of editable fields).", body: true, params: [idParam] },
  { path: "/api/v1/reports/[id]", method: "delete", scope: "reports:write", summary: "Delete a saved report (and its annotations / dashboard widgets).", params: [idParam] },
  { path: "/api/v1/virtual-tags", method: "get", scope: "virtual-tags:read", summary: "Virtual tags and their ordered rules." },
  { path: "/api/v1/virtual-tags", method: "post", scope: "virtual-tags:write", summary: "Create a virtual tag.", body: true, status: 201 },
  { path: "/api/v1/virtual-tags/[id]", method: "get", scope: "virtual-tags:read", summary: "One virtual tag.", params: [idParam] },
  { path: "/api/v1/virtual-tags/[id]", method: "put", scope: "virtual-tags:write", summary: "Update a virtual tag.", body: true, params: [idParam] },
  { path: "/api/v1/virtual-tags/[id]", method: "delete", scope: "virtual-tags:write", summary: "Delete a virtual tag (refused if an allocation policy still uses it).", params: [idParam] },
  { path: "/api/v1/budgets", method: "get", scope: "budgets:read", summary: "Sightline budgets (config only; no live Cost Explorer evaluation)." },
  { path: "/api/v1/budgets", method: "post", scope: "budgets:write", summary: "Create a Sightline budget.", body: true, status: 201 },
  { path: "/api/v1/budgets/[id]", method: "get", scope: "budgets:read", summary: "One Sightline budget.", params: [idParam] },
  { path: "/api/v1/budgets/[id]", method: "put", scope: "budgets:write", summary: "Update a Sightline budget (full replace of editable fields).", body: true, params: [idParam] },
  { path: "/api/v1/budgets/[id]", method: "delete", scope: "budgets:write", summary: "Delete a Sightline budget.", params: [idParam] },
  { path: "/api/v1/dashboards", method: "get", scope: "dashboards:read", summary: "Dashboards (widgets only; no share links or PDF)." },
  { path: "/api/v1/dashboards", method: "post", scope: "dashboards:write", summary: "Create a dashboard.", body: true, status: 201 },
  { path: "/api/v1/dashboards/[id]", method: "get", scope: "dashboards:read", summary: "One dashboard.", params: [idParam] },
  { path: "/api/v1/dashboards/[id]", method: "put", scope: "dashboards:write", summary: "Update a dashboard (full replace of editable fields).", body: true, params: [idParam] },
  { path: "/api/v1/dashboards/[id]", method: "delete", scope: "dashboards:write", summary: "Delete a dashboard (and revoke its share links).", params: [idParam] },
  { path: "/api/v1/notification-channels", method: "get", scope: "notifications:read", summary: "Notification channels (no URLs, signing secrets or SMTP passwords; email non-secret fields included)." },
  { path: "/api/v1/notification-channels", method: "post", scope: "notifications:write", summary: "Create a notification channel (secrets write-only; never sends).", body: true, status: 201 },
  { path: "/api/v1/notification-channels/[id]", method: "get", scope: "notifications:read", summary: "One notification channel (no secrets).", params: [idParam] },
  { path: "/api/v1/notification-channels/[id]", method: "put", scope: "notifications:write", summary: "Update a notification channel (omitted secrets keep stored values; never sends).", body: true, params: [idParam] },
  { path: "/api/v1/notification-channels/[id]", method: "delete", scope: "notifications:write", summary: "Delete a notification channel (refused while rules/digest still reference it).", params: [idParam] },
  { path: "/api/v1/notification-rules", method: "get", scope: "notifications:read", summary: "Notification routing rules (event → channel ids)." },
  { path: "/api/v1/notification-rules", method: "post", scope: "notifications:write", summary: "Create a notification routing rule (existing channel ids only; never sends).", body: true, status: 201 },
  { path: "/api/v1/notification-rules/[id]", method: "get", scope: "notifications:read", summary: "One notification routing rule.", params: [idParam] },
  { path: "/api/v1/notification-rules/[id]", method: "put", scope: "notifications:write", summary: "Update a notification routing rule (full replace).", body: true, params: [idParam] },
  { path: "/api/v1/notification-rules/[id]", method: "delete", scope: "notifications:write", summary: "Delete a notification routing rule (channels untouched).", params: [idParam] },
  { path: "/api/v1/custom-providers", method: "get", scope: "custom-providers:read", summary: "Custom (non-AWS) cost providers with per-month import totals." },
  { path: "/api/v1/custom-providers", method: "post", scope: "custom-providers:write", summary: "Create a custom provider ({ name, currency, description? }; max 20).", body: true, status: 201 },
  { path: "/api/v1/custom-providers/[id]", method: "get", scope: "custom-providers:read", summary: "One custom provider.", params: [idParam] },
  { path: "/api/v1/custom-providers/[id]", method: "put", scope: "custom-providers:write", summary: "Update a custom provider (omitted fields kept; currency locked once data is imported).", body: true, params: [idParam] },
  { path: "/api/v1/custom-providers/[id]", method: "delete", scope: "custom-providers:write", summary: "Delete a custom provider and all of its imported cost data.", params: [idParam] },
  { path: "/api/v1/saas-connections", method: "get", scope: "custom-providers:read", summary: "Native SaaS cost connections (Datadog, Snowflake, MongoDB Atlas, Databricks, Confluent Cloud, Redis Cloud, New Relic): settings, billed-via and last sync status. Keys are never returned (Snowflake shows its public key fingerprint, Atlas, Databricks, Confluent, Redis Cloud and New Relic the last 4 characters of their keys; New Relic also shows its edition, data option and any rates you set); connections are created by admins in the app." },
  {
    path: "/api/v1/saas-connections/[id]/workloads",
    method: "get",
    scope: "custom-providers:read",
    summary:
      "Snowflake / Databricks workload cost for one month (per-query attribution): cost by user, warehouse and query tag (Snowflake) or user, warehouse, job, notebook and query source (Databricks); attributed, idle, other and unattributed warehouse cost; and the costliest query groups (Snowflake parameterized query hash with its costliest query id, Databricks statement id) from the last sync. Query text is never stored. Read-only; reads stored data only.",
    params: [
      { name: "id", schema: { type: "string", pattern: "^sc-[a-z0-9]{10}$" }, description: "SaaS connection id." },
      { name: "month", schema: { type: "string", pattern: "^\\d{4}-\\d{2}$" }, description: "Month (YYYY-MM); defaults to the current month." },
      { name: "limit", schema: { type: "integer", minimum: 1, maximum: 50 }, description: "Rows per ranking (default 10)." },
    ],
  },
  {
    path: "/api/v1/saas-connections/[id]/cost-by-tag",
    method: "get",
    scope: "custom-providers:read",
    summary:
      "Datadog cost by tag for one month (Cost Attribution, opt-in on the connection): the billed cost of closed months split by the connection's Datadog tag keys (for example team or service), top values per key and per product family, and tagged / untagged / other / pending / unmatched / unattributed totals. Pieces always add up to the billed figure. Read-only; reads stored data only.",
    params: [
      { name: "id", schema: { type: "string", pattern: "^sc-[a-z0-9]{10}$" }, description: "SaaS connection id (a Datadog connection)." },
      { name: "month", schema: { type: "string", pattern: "^\\d{4}-\\d{2}$" }, description: "Month (YYYY-MM); defaults to the current month." },
      { name: "limit", schema: { type: "integer", minimum: 1, maximum: 50 }, description: "Values per tag key (default 10)." },
    ],
  },
  { path: "/api/v1/custom-providers/[id]/imports", method: "get", scope: "custom-providers:read", summary: "A custom provider's last 50 CSV imports, newest first.", params: [idParam] },
  {
    path: "/api/v1/custom-providers/[id]/imports",
    method: "post",
    scope: "custom-providers:write",
    summary: "Import a FOCUS 1.x CSV (text/csv, 10 MB max). Replaces the months in the file; errors are 422 with line numbers and store nothing.",
    csv: true,
    params: [
      idParam,
      { name: "dryRun", schema: { type: "string", enum: ["1"] }, description: "1 to preview per-month totals and before/after without storing." },
      { name: "spread", schema: { type: "string", enum: ["0", "1"] }, description: "0 books multi-day charges on their start day instead of spreading them (default 1)." },
    ],
  },
  { path: "/api/v1/unit-metrics", method: "get", scope: "unit-metrics:read", summary: "Unit-cost metrics with a summary of their stored daily values." },
  { path: "/api/v1/unit-metrics", method: "post", scope: "unit-metrics:write", summary: "Create a business metric ({ name, unit, kind?: count|revenue, currency? (revenue), source: csv|api|cloudwatch|datadog|metronome, cloudwatch? | datadog? { connectionId, query, rollup } | metronome? { connectionId, measure, billableMetricId?, customerIds? }, scope? }; max 50).", body: true, status: 201 },
  { path: "/api/v1/unit-metrics/[id]", method: "get", scope: "unit-metrics:read", summary: "One unit metric.", params: [idParam] },
  { path: "/api/v1/unit-metrics/[id]", method: "put", scope: "unit-metrics:write", summary: "Update a unit metric (full replace of the definition; stored values kept).", body: true, params: [idParam] },
  { path: "/api/v1/unit-metrics/[id]", method: "delete", scope: "unit-metrics:write", summary: "Delete a unit metric, its stored values and its dashboard widgets.", params: [idParam] },
  { path: "/api/v1/unit-metrics/[id]/points", method: "get", scope: "unit-metrics:read", summary: "A unit metric's stored daily values, oldest first.", params: [idParam] },
  {
    path: "/api/v1/unit-metrics/[id]/points",
    method: "post",
    scope: "unit-metrics:write",
    summary: "Store daily values: JSON { points: [{ date, value }] } or a date,value CSV (1 MB, 5000 points max). Any invalid row stores nothing.",
    body: true,
    csv: true,
    csvDescription: "date,value lines (YYYY-MM-DD, number: non-negative for count metrics, may be negative for revenue); header optional; duplicate dates summed.",
    maxMb: 1,
    params: [idParam, { name: "mode", schema: { type: "string", enum: ["merge", "replace"] }, description: "merge (default) overwrites matching dates; replace keeps only the uploaded points." }],
  },
  { path: "/api/v1/unit-metrics/[id]/points", method: "delete", scope: "unit-metrics:write", summary: "Clear every stored daily value of a unit metric.", params: [idParam] },
  {
    path: "/api/v1/gross-margin",
    method: "get",
    scope: "costs:read",
    summary:
      "Gross margin for a revenue metric: revenue − allocated cost and margin % per day, ISO week and month, plus totals. The key also needs unit-metrics:read. Cost side: policy + team (a showback team: direct cost plus its shared-pool share), or filter / filter.<dim> / vtag (cost explorer rules), else the metric's own cost scope. Revenue and cost must share one currency (409 otherwise; no FX). Days without a revenue value are excluded and listed in missingDays. format=csv returns the chosen period.",
    params: [
      { name: "metric", schema: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,40}$" }, description: "Revenue metric id (required)." },
      dateParam("start", "Inclusive start date."),
      dateParam("end", "Exclusive end date."),
      { name: "costMetric", schema: { type: "string", enum: ["unblended", "net_unblended", "amortized", "net_amortized"] }, description: "Cost basis (default unblended)." },
      { name: "filter", schema: { type: "string", maxLength: 4000 }, description: "Sightline filter expression for the cost side." },
      { name: "policy", schema: { type: "string" }, description: "Allocation policy id (with team)." },
      { name: "team", schema: { type: "string" }, description: "Team value in that policy (with policy)." },
      { name: "format", schema: { type: "string", enum: ["json", "csv"] }, description: "json (default) or csv." },
      { name: "period", schema: { type: "string", enum: ["daily", "weekly", "monthly"] }, description: "CSV rows (default daily)." },
    ],
  },
  { path: "/api/v1/metric-connections", method: "get", scope: "unit-metrics:read", summary: "Business metric connections (Datadog metrics query, Metronome): name, kind, site, key hints and last test, plus the last sync per metric. Never returns keys." },
  {
    path: "/api/v1/llm-usage",
    method: "get",
    scope: "llm-usage:read",
    summary: "LLM / AI spend breakdown across connected providers, gateways (LiteLLM, Kong AI Gateway, Cloudflare AI Gateway), Cursor, Fireworks AI, Baseten, ElevenLabs and OpenTelemetry, de-duplicated across sources (billed > gateway > telemetry for cost; telemetry keeps attribution), with a reconciliation summary.",
    params: [dateParam("start", "First day (YYYY-MM-DD, UTC). Default: 30 days before end."), dateParam("end", "Day after the last day (exclusive). Default: today (UTC). At most 31 days."), { name: "groupBy", schema: { type: "string" }, description: "model, key, provider (source), vendor (who bills it), project, day, developer, team, app, customer, agent, feature, environment, unit, or extra:<attribute>." }, { name: "dedupe", schema: { type: "string", enum: ["0", "1"] }, description: "1 (default) de-duplicates across sources; 0 returns the naive per-source sum for audit." }],
  },
  {
    path: "/api/v1/llm-usage/reconciliation",
    method: "get",
    scope: "llm-usage:read",
    summary: "Billed vs usage-estimated LLM spend per billing vendor and day: variance (USD and %), overlap removed, unmatched usage records with reasons, attribution coverage and confidence.",
    params: [dateParam("start", "First day (YYYY-MM-DD, UTC)."), dateParam("end", "Day after the last day (exclusive). At most 31 days.")],
  },
  { path: "/api/v1/custom-providers/[id]/imports", method: "delete", scope: "custom-providers:write", summary: "Clear one month of a custom provider's imported data.", params: [idParam, { name: "month", schema: { type: "string", pattern: "^\\d{4}-\\d{2}$" }, description: "Month to clear (YYYY-MM)." }] },
];

/** True when the operation belongs to a Sightline Enterprise feature. */
export const isEnterpriseOp = (path: string) => Boolean(eeFeatureForPath(path.replace(/\[(\w+)\]/g, "x")));

/**
 * The OpenAPI 3.1 document. `enterprise: false` leaves out Sightline Enterprise
 * operations (Community builds, and the checked-in docs/openapi.json); with
 * `true` they are included and marked `x-sightline-edition: enterprise`.
 */
export function openApiDocument(serverUrl?: string, opts: { enterprise?: boolean } = {}) {
  const enterprise = opts.enterprise ?? true;
  const err = (d: string) => ({ description: d, content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } });
  const paths: Record<string, Record<string, object>> = {};
  for (const op of V1_OPERATIONS) {
    const ee = isEnterpriseOp(op.path);
    if (ee && !enterprise) continue;
    const typed = OP_SCHEMAS[`${op.method} ${op.path}`];
    const openPath = op.path.replace(/\[(\w+)\]/g, "{$1}");
    const entry = (paths[openPath] ??= {});
    const opId = `${op.method}${op.path.replace("/api/v1/", "").replace(/\[(\w+)\]/g, "_$1").replace(/\W+(\w)/g, (_m, c: string) => c.toUpperCase())}`;
    const notes = [op.scope ? `Requires the \`${op.scope}\` scope.` : "Any valid key.", ee ? "Sightline Enterprise: answers 402 without a licence and 404 in Community builds." : ""].filter(Boolean).join(" ");
    entry[op.method] = {
      tags: [tagFor(op.path)],
      summary: op.summary,
      description: notes,
      operationId: opId,
      security: [{ apiKey: [] }],
      ...(op.scope ? { "x-required-scope": op.scope } : {}),
      ...(ee ? { "x-sightline-edition": "enterprise" } : {}),
      parameters: (op.params ?? []).map((p) => ({
        in: p.name === "id" && op.path.includes("[id]") ? "path" : "query",
        required: p.name === "id" && op.path.includes("[id]"),
        ...p,
      })),
      ...(op.body || op.csv
        ? {
            requestBody: {
              required: true,
              content: {
                ...(op.body
                  ? {
                      "application/json": {
                        schema: typed?.request ? ref(typed.request) : { type: "object", description: "Same shape as the session UI create/update body." },
                        ...(EXAMPLES[exampleKey(op.path)] ? { example: EXAMPLES[exampleKey(op.path)] } : {}),
                      },
                    }
                  : {}),
                ...(op.csv ? { "text/csv": { schema: { type: "string", description: op.csvDescription ?? "FOCUS 1.x CSV (ChargePeriodStart, BilledCost, … columns)." } } } : {}),
              },
            },
          }
        : {}),
      responses: {
        [String(op.status ?? 200)]: { description: "OK", content: { "application/json": { schema: typed?.response ?? { type: "object" } } } },
        ...(op.body || op.csv || op.params?.length ? { "400": err("Invalid id, query parameter or body.") } : {}),
        "401": err("Missing, unknown, revoked or expired key."),
        ...(ee ? { "402": err("Sightline Enterprise feature without a valid licence.") } : {}),
        "403": err("The key lacks the required scope."),
        "404": err("Resource not found."),
        ...(op.csv && !op.body ? { "413": err(`Upload larger than ${op.maxMb ?? 10} MB.`), "415": err("Body is not a CSV."), "422": err("CSV validation failed; `errors` lists up to 25 line-numbered problems and nothing was stored.") } : {}),
        ...(op.csv && op.body ? { "413": err(`Upload larger than ${op.maxMb ?? 10} MB.`), "415": err("Body is neither JSON nor CSV.") } : {}),
        "429": { ...err("Over 120 requests a minute for this key, counted across all instances."), headers: { "Retry-After": { schema: { type: "integer" } } } },
      },
    };
  }
  const usedTags = new Set(Object.values(paths).flatMap((m) => Object.values(m).map((o) => (o as { tags: string[] }).tags[0])));
  return {
    openapi: "3.1.0",
    info: {
      title: "Sightline public API",
      version: "1.2.0",
      license: { name: "AGPL-3.0-only", identifier: "AGPL-3.0-only" },
      description: `Scoped API for FinOps-as-code. Create a key in Admin → API keys and send \`Authorization: Bearer slk_…\`. Scopes: ${API_SCOPES.join(", ")}. Filters use the Sightline filter language (VQL-compatible; validate with POST /api/v1/filters/validate). Write scopes mutate saved reports, virtual tags, budgets, dashboards, notification channels, notification routing rules, custom providers (including FOCUS CSV cost imports) and unit metrics (including their daily values). Nothing here changes AWS, sends a message, creates a share link or evaluates live Cost Explorer data. Channel secrets (webhook URLs, signing secrets, SMTP passwords) are write-only and never returned. Schedule channel IDs may be set on write but are never returned on read. Digest / rate-limit / dedupe stay admin-UI-only. The same keys work with the MCP server at /api/mcp.`,
    },
    externalDocs: { description: "Sightline documentation", url: "https://github.com/civilisedcoder/sightline-oss/tree/main/docs" },
    ...(serverUrl ? { servers: [{ url: serverUrl }] } : {}),
    tags: TAGS.filter((t) => usedTags.has(t.name)).map(({ name, description }) => ({ name, description })),
    paths,
    components: {
      securitySchemes: { apiKey: { type: "http", scheme: "bearer", bearerFormat: "slk_<id>_<secret>" } },
      schemas: SCHEMAS,
    },
  };
}
