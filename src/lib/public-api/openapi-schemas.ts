/**
 * Request and response schemas for the public v1 API (OpenAPI 3.1 / JSON Schema 2020-12).
 * Kept honest by src/lib/public-api/__tests__/openapi-contract.test.ts, which calls the
 * real handlers and validates every documented request example and response against
 * these schemas. Objects stay open (no additionalProperties: false) so adding a field
 * is not a breaking change; removing or renaming one fails the contract test.
 */
import { VTAG_DIMS, VTAG_OPS } from "@/lib/allocation/virtual-tags";
import { BUDGET_SCOPE_KINDS } from "@/lib/budgets/budgets";
import { EVENT_TYPES } from "@/lib/notify/types";
import { API_SCOPES } from "./keys";

type Schema = Record<string, unknown>;
export const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const str = (description?: string, extra: Schema = {}): Schema => ({ type: "string", ...(description ? { description } : {}), ...extra });
const num = (description?: string): Schema => ({ type: "number", ...(description ? { description } : {}) });
const int = (description?: string): Schema => ({ type: "integer", ...(description ? { description } : {}) });
const bool = (description?: string): Schema => ({ type: "boolean", ...(description ? { description } : {}) });
const dateTime = str("ISO 8601 timestamp (UTC).", { format: "date-time" });
const day = str("Calendar day, YYYY-MM-DD.", { pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
const nullable = (s: Schema): Schema => ({ anyOf: [s, { type: "null" }] });
const arr = (items: Schema, description?: string): Schema => ({ type: "array", items, ...(description ? { description } : {}) });
const obj = (properties: Record<string, Schema>, required: string[] = [], description?: string): Schema => ({
  type: "object",
  ...(description ? { description } : {}),
  properties,
  ...(required.length ? { required } : {}),
});
/** `{ <key>: <schema> }` response envelope. */
export const envelope = (key: string, schema: Schema): Schema => obj({ [key]: schema }, [key]);

const reportRange: Schema = {
  description: "Date range of the report.",
  oneOf: [
    obj({ kind: { const: "month-to-date" } }, ["kind"]),
    obj({ kind: { const: "last-month" } }, ["kind"]),
    obj({ kind: { const: "last-days" }, days: { type: "integer", minimum: 1 } }, ["kind", "days"]),
    obj({ kind: { const: "fixed" }, start: day, end: day }, ["kind", "start", "end"]),
  ],
};
const reportSchedule = obj(
  { frequency: str(undefined, { enum: ["weekly", "monthly"] }), weekday: { type: "integer", minimum: 1, maximum: 7, description: "ISO weekday, 1 (Monday) to 7, weekly schedules." }, dayOfMonth: { type: "integer", minimum: 1, maximum: 28, description: "Monthly schedules." }, attachPdf: bool("Attach the PDF to email sends (default true).") },
  ["frequency"],
  "Email/Slack delivery schedule. Channel ids are write-only and never returned."
);
const vtagCondition = obj({ dim: str(undefined, { enum: [...VTAG_DIMS] }), op: str(undefined, { enum: [...VTAG_OPS] }), tagKey: str("Tag key (dim tag)."), values: arr(str()) }, ["dim", "op", "values"]);
const vtagRule = obj({ id: str(), value: str("Value assigned when the rule matches."), conditions: arr(vtagCondition), filter: str("Sightline filter expression (alternative to conditions).") }, ["value"]);
const budgetScope = obj({ kind: str(undefined, { enum: [...BUDGET_SCOPE_KINDS] }), values: arr(str()), tagKey: str(), filter: str() }, ["kind"]);
const widget: Schema = {
  oneOf: [
    obj({ kind: { const: "report" }, reportId: str() }, ["kind", "reportId"]),
    obj({ kind: { const: "unit-cost" }, metricId: str() }, ["kind", "metricId"]),
    obj({ kind: { const: "showback" }, policyId: str() }, ["kind", "policyId"]),
  ],
};
const ruleEvents = EVENT_TYPES.filter((e) => e !== "digest.weekly");

export const SCHEMAS: Record<string, Schema> = {
  Error: obj({ error: str("Short error message."), detail: str("More detail, when available."), errors: arr(str(), "Line-numbered validation errors (CSV imports).") }, ["error"]),
  Ok: obj({ ok: { const: true } }, ["ok"]),
  ApiKeyInfo: obj(
    { id: str(), name: str(), prefix: str("First characters of the key, safe to log."), scopes: arr({ type: "string", enum: [...API_SCOPES] }), expiresAt: dateTime },
    ["id", "name", "prefix", "scopes"]
  ),
  VersionInfo: obj(
    {
      version: str("Sightline version (semver), from the build.", { examples: ["0.1.0"] }),
      commit: nullable(str("Short git commit of the build, when recorded.")),
      buildDate: nullable(dateTime),
      edition: { type: "string", enum: ["community", "enterprise"], description: "Edition in effect: enterprise only with a valid licence." },
      build: { type: "string", enum: ["community", "enterprise"], description: "Code in this build (Enterprise builds include ee/)." },
      licence: str("AGPL-3.0-only, or Sightline Enterprise licence."),
      licenceExpiresAt: nullable(dateTime),
      updateAvailable: bool("A newer release is published for this edition (cached weekly check)."),
      latestVersion: nullable(str("Latest published version for this edition, when known.")),
      pricing: obj(
        {
          version: str("Synced price version, or bundled-<date>."),
          source: { type: "string", enum: ["synced", "bundled"] },
          asOf: day,
        },
        ["version", "source", "asOf"],
        "List prices calculations use right now."
      ),
    },
    ["version", "commit", "buildDate", "edition", "build", "licence", "licenceExpiresAt", "updateAvailable", "latestVersion", "pricing"]
  ),
  FilterInput: obj({ filter: str("Sightline filter expression.", { maxLength: 4000 }) }, ["filter"]),
  FilterValidation: obj(
    {
      valid: bool(),
      canonical: str("Normalised form of the expression."),
      branches: int("Number of OR branches after normalisation."),
      usesClassicFilters: bool("True when the expression maps onto the classic per-dimension filters."),
      compiled: obj({ where: arr(arr({ type: "object" })) }, [], "Compiled predicate (OR of AND groups)."),
      error: str(),
      detail: str(),
      position: int(),
      line: int(),
      column: int(),
    },
    ["valid"]
  ),
  ScanSummary: obj(
    {
      scannedAt: dateTime,
      mode: str(undefined, { enum: ["live", "fixture"] }),
      accountId: str(),
      accountLabel: str(),
      scope: str(undefined, { enum: ["account", "organization"] }),
      regions: arr(str()),
      opportunityCount: int(),
      findingCount: int(),
      potentialMonthlySaving: num("Sum of estimated monthly savings, in the scan currency."),
      billingWarning: str(),
    },
    ["scannedAt", "mode", "accountId", "regions", "opportunityCount", "findingCount", "potentialMonthlySaving"]
  ),
  Opportunity: obj(
    {
      id: str(),
      checkId: str("Check that produced it, e.g. ec2.unattached-ebs."),
      status: str("open, dismissed, in-progress, realised, …"),
      resource: obj({ id: str(), type: str(), accountId: str(), accountName: str(), region: str() }, ["id", "type"]),
      currentMonthlyCost: num(),
      estimatedMonthlySaving: num(),
      estimatedAnnualSaving: num(),
      currency: str("ISO 4217 code."),
      savingUnknown: bool("True when the saving could not be priced; the amounts are 0."),
      summary: str(),
    },
    ["id", "checkId", "status", "resource", "estimatedMonthlySaving", "currency", "summary"]
  ),
  OpportunityList: obj({ scannedAt: nullable(dateTime), total: int("Matching rows before the limit."), opportunities: arr(ref("Opportunity")) }, ["scannedAt", "total", "opportunities"]),
  Report: obj(
    { id: str(), name: str(), description: str(), params: str("Cost explorer query string (groupBy, metric, granularity, …)."), filter: str(), range: reportRange, chart: str(undefined, { enum: ["stacked", "table"] }), folder: str(), forecast: bool(), schedule: reportSchedule, updatedAt: dateTime },
    ["id", "name", "params", "range", "forecast", "updatedAt"]
  ),
  ReportInput: obj(
    { name: str(undefined, { minLength: 1 }), description: str(), params: str(), filter: str(), range: reportRange, chart: str(undefined, { enum: ["stacked", "table"] }), folder: str(), forecast: bool(), schedule: { ...reportSchedule, properties: { ...(reportSchedule.properties as object), channelIds: arr(str()) } } },
    ["name"]
  ),
  VirtualTag: obj(
    { id: str(), key: str("Tag key shown in cost views."), description: str(), defaultValue: str(), backfill: bool(), effectiveFrom: day, rules: arr(vtagRule, "Evaluated in order; the first match wins."), updatedAt: dateTime },
    ["id", "key", "rules", "updatedAt"]
  ),
  VirtualTagInput: obj({ key: str(undefined, { minLength: 1 }), description: str(), defaultValue: str(), backfill: bool(), effectiveFrom: day, rules: arr(vtagRule) }, ["key", "rules"]),
  Budget: obj({ id: str(), name: str(), amount: num("Monthly amount."), alertPercent: num(), scope: budgetScope, createdAt: dateTime }, ["id", "name", "amount", "scope"]),
  BudgetInput: obj({ name: str(undefined, { minLength: 1 }), amount: { type: "number", exclusiveMinimum: 0 }, alertPercent: num(), scope: budgetScope }, ["name", "amount"]),
  Dashboard: obj({ id: str(), name: str(), widgets: arr(widget), updatedAt: dateTime }, ["id", "name", "widgets", "updatedAt"]),
  DashboardInput: obj({ name: str(undefined, { minLength: 1 }), widgets: arr(widget) }, ["name"]),
  NotificationChannel: obj(
    { id: str(), name: str(), kind: str(undefined, { enum: ["webhook", "slack", "teams", "email"] }), enabled: bool(), email: { type: "object", description: "Non-secret email settings (kind email)." } },
    ["id", "name", "kind", "enabled"]
  ),
  NotificationChannelInput: obj(
    {
      name: str(undefined, { minLength: 1 }),
      kind: str(undefined, { enum: ["webhook", "slack", "teams", "email"] }),
      enabled: bool(),
      url: str("Write-only. Webhook / Slack / Teams URL (https).", { format: "uri", writeOnly: true }),
      signingSecret: str("Write-only. HMAC signing secret for webhooks (16+ characters).", { writeOnly: true }),
      email: { type: "object", description: "Email settings; smtp.password is write-only." },
    },
    ["name", "kind"]
  ),
  NotificationRule: obj(
    { id: str(), event: str(undefined, { enum: ruleEvents }), channelIds: arr(str()), minAmount: nullable(num()), severities: arr(str(undefined, { enum: ["low", "medium", "high"] })) },
    ["id", "event", "channelIds", "minAmount", "severities"]
  ),
  NotificationRuleInput: obj({ event: str(undefined, { enum: ruleEvents }), channelIds: arr(str(), "Existing channel ids; unknown ids are rejected."), minAmount: num(), severities: arr(str(undefined, { enum: ["low", "medium", "high"] })) }, ["event", "channelIds"]),
  CustomProvider: obj(
    {
      id: str(),
      name: str(),
      currency: str(),
      description: nullable(str()),
      createdAt: dateTime,
      updatedAt: dateTime,
      months: { type: "object", description: "Per-month import summary keyed by YYYY-MM.", additionalProperties: obj({ lines: int(), billed: num(), effective: num(), importId: str(), importedAt: dateTime }) },
      connector: nullable(obj({ kind: str(), connectionId: str(), site: str() })),
      excludedFromCosts: bool(),
    },
    ["id", "name", "currency", "months", "connector", "excludedFromCosts"]
  ),
  CustomProviderInput: obj({ name: str(undefined, { minLength: 1 }), currency: str("ISO 4217 code; locked once data is imported."), description: str() }, ["name", "currency"]),
  UnitMetric: obj(
    {
      id: str(),
      name: str(),
      unit: str(),
      kind: str(undefined, { enum: ["count", "revenue"] }),
      currency: nullable(str()),
      source: str(undefined, { enum: ["csv", "api", "cloudwatch", "datadog", "metronome"] }),
      cloudwatch: nullable({ type: "object" }),
      datadog: nullable({ type: "object" }),
      metronome: nullable({ type: "object" }),
      scope: obj({ filters: { type: "object" }, tagKey: nullable(str()), vtagId: nullable(str()) }),
      updatedAt: dateTime,
      points: obj({ count: int(), firstDate: nullable(day), lastDate: nullable(day) }, ["count"]),
    },
    ["id", "name", "unit", "kind", "source", "scope", "points"]
  ),
  UnitMetricInput: obj(
    { name: str(undefined, { minLength: 1 }), unit: str(), kind: str(undefined, { enum: ["count", "revenue"] }), currency: str(), source: str(undefined, { enum: ["csv", "api", "cloudwatch", "datadog", "metronome"] }), cloudwatch: { type: "object" }, scope: obj({ filters: { type: "object" }, tagKey: str(), vtagId: str() }) },
    ["name", "unit", "source"]
  ),
  UnitMetricPoint: obj({ date: day, value: num() }, ["date", "value"]),
  UnitMetricPointsInput: obj({ points: arr(ref("UnitMetricPoint"), "At most 5000 points.") }, ["points"]),
};

/** Request examples, keyed by the first path segment after /api/v1 (also used for the curl examples in docs/api-reference.md). */
export const EXAMPLES: Record<string, object> = {
  reports: { name: "Service spend", params: "groupBy=service&metric=amortized", filter: "costs.provider = 'aws' AND tags.env != 'dev'", range: { kind: "month-to-date" }, chart: "stacked", folder: "Finance", forecast: true },
  "virtual-tags": { key: "Team", defaultValue: "(unallocated)", backfill: true, rules: [{ value: "Compute", conditions: [{ dim: "service", op: "in", values: ["AmazonEC2"] }] }] },
  budgets: { name: "AWS monthly", amount: 1000, alertPercent: 80, scope: { kind: "total", values: [] } },
  dashboards: { name: "FinOps overview", widgets: [{ kind: "report", reportId: "rep-example" }] },
  "notification-channels": { name: "FinOps webhook", kind: "webhook", enabled: true, url: "https://hooks.example.com/sightline", signingSecret: "change-me-at-least-16-chars" },
  "custom-providers": { name: "Datadog", currency: "USD", description: "Monthly FOCUS export" },
  "unit-metrics": { name: "Orders", unit: "order", source: "api", scope: { filters: { service: ["AmazonEC2", "AmazonRDS"] } } },
  "unit-metrics-points": { points: [{ date: "2026-10-01", value: 1200 }, { date: "2026-10-02", value: 1350 }] },
  ask: { question: "What did we spend last month by service, compared with the month before?" },
  filters: { filter: "costs.provider = 'aws' AND (costs.service IN ('AmazonEC2', 'AmazonRDS') OR tags.team LIKE 'pay%')" },
  "notification-rules": { event: "anomaly", channelIds: ["00000000-0000-4000-8000-000000000001"], minAmount: 50, severities: ["medium", "high"] },
};

/** Example key for an operation's JSON body. */
export const exampleKey = (path: string) => (path.endsWith("/points") ? "unit-metrics-points" : path.split("/")[3]!);

export interface OpSchema {
  /** Component name of the JSON request body. */
  request?: string;
  /** Success response body. */
  response: Schema;
}

const crud = (root: string, one: string, many: string, schema: string, input: string): Record<string, OpSchema> => ({
  [`get /api/v1/${root}`]: { response: envelope(many, arr(ref(schema))) },
  [`post /api/v1/${root}`]: { request: input, response: envelope(one, ref(schema)) },
  [`get /api/v1/${root}/[id]`]: { response: envelope(one, ref(schema)) },
  [`put /api/v1/${root}/[id]`]: { request: input, response: envelope(one, ref(schema)) },
  [`delete /api/v1/${root}/[id]`]: { response: ref("Ok") },
});

/** Typed request/response bodies by `<method> <path>`. Operations not listed (Enterprise ones) document a generic object. */
export const OP_SCHEMAS: Record<string, OpSchema> = {
  "get /api/v1/me": { response: envelope("key", ref("ApiKeyInfo")) },
  "get /api/v1/version": { response: envelope("version", ref("VersionInfo")) },
  "get /api/v1/filters/validate": { response: ref("FilterValidation") },
  "post /api/v1/filters/validate": { request: "FilterInput", response: ref("FilterValidation") },
  "get /api/v1/scans/latest": { response: obj({ scan: nullable(ref("ScanSummary")) }, ["scan"]) },
  "get /api/v1/opportunities": { response: ref("OpportunityList") },
  ...crud("reports", "report", "reports", "Report", "ReportInput"),
  ...crud("virtual-tags", "virtualTag", "virtualTags", "VirtualTag", "VirtualTagInput"),
  ...crud("budgets", "budget", "budgets", "Budget", "BudgetInput"),
  ...crud("dashboards", "dashboard", "dashboards", "Dashboard", "DashboardInput"),
  ...crud("notification-channels", "channel", "channels", "NotificationChannel", "NotificationChannelInput"),
  ...crud("notification-rules", "rule", "rules", "NotificationRule", "NotificationRuleInput"),
  ...crud("custom-providers", "provider", "providers", "CustomProvider", "CustomProviderInput"),
  "get /api/v1/custom-providers/[id]/imports": { response: envelope("imports", arr({ type: "object", description: "Import record: id, outcome, rows, months, billed, sha256, importedAt." })) },
  "post /api/v1/custom-providers/[id]/imports": { response: { type: "object", description: "{ import, preview } or, with dryRun=1, { dryRun: true, preview, changes }." } },
  "delete /api/v1/custom-providers/[id]/imports": { response: ref("Ok") },
  ...crud("unit-metrics", "metric", "metrics", "UnitMetric", "UnitMetricInput"),
  "get /api/v1/unit-metrics/[id]/points": { response: envelope("points", arr(ref("UnitMetricPoint"))) },
  "post /api/v1/unit-metrics/[id]/points": { request: "UnitMetricPointsInput", response: obj({ received: int(), stored: int() }, ["received", "stored"]) },
  "delete /api/v1/unit-metrics/[id]/points": { response: ref("Ok") },
};

/** Tag (group) for each path, in display order. */
export const TAGS: { name: string; description: string; roots: string[] }[] = [
  { name: "Account", description: "The calling API key and the running Sightline version.", roots: ["me", "version"] },
  { name: "Scans and savings", description: "Latest scan summary and ranked savings opportunities.", roots: ["scans", "opportunities"] },
  { name: "Filters", description: "Validate Sightline filter expressions before saving them.", roots: ["filters"] },
  { name: "Reports", description: "Saved cost explorer reports.", roots: ["reports"] },
  { name: "Dashboards", description: "Dashboards of report, unit-cost and showback widgets.", roots: ["dashboards"] },
  { name: "Budgets", description: "Budget definitions (evaluation stays in the app).", roots: ["budgets"] },
  { name: "Allocation", description: "Virtual tags: rule-based cost allocation.", roots: ["virtual-tags"] },
  { name: "Notifications", description: "Channels (secrets write-only) and routing rules. The API never sends messages.", roots: ["notification-channels", "notification-rules"] },
  { name: "Custom providers", description: "Non-AWS bills imported as FOCUS CSV.", roots: ["custom-providers"] },
  { name: "Unit costs", description: "Business metrics and their daily values.", roots: ["unit-metrics"] },
  { name: "Enterprise", description: "Sightline Enterprise operations (licence required; absent from Community builds).", roots: ["ask", "iac", "saas-connections", "gross-margin", "metric-connections", "llm-usage"] },
];
export const tagFor = (path: string) => TAGS.find((t) => t.roots.includes(path.split("/")[3]!))?.name ?? "Other";
