/**
 * Sightline module registry. A module is a FinOps domain (AWS, LLM, …) with
 * its own route space, nav, config and opportunity source. Adding a domain is
 * a registration here plus its pages under src/app/(app)/<id>/.
 *
 * Pure (no React/Next) so it is unit-tested and shared by app, demo and tests.
 */
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import { isSavingsOpportunity } from "@/lib/scan-engine/savings-filter";

export type ModuleId = "aws" | "llm" | "kubernetes" | "custom" | "data-warehouse" | "observability";
export type ModuleStatus = "active" | "coming-soon";

export interface ModuleNavItem {
  href: string;
  label: string;
  icon: string;
}

/** Marks a config field that needs Sightline Enterprise (see src/lib/licensing/features.ts). */
export type Edition = "enterprise";

export interface ModuleConfigField {
  key: string;
  label: string;
  kind: "text" | "select" | "secret" | "list";
  /** Secrets are write-only: stored encrypted at rest, never returned. */
  secret?: boolean;
  /** Environment variable that can supply the value in-account. */
  envVar?: string;
  help?: string;
  status?: ModuleStatus;
  /** Set when the field belongs to a Sightline Enterprise feature. */
  edition?: Edition;
}

export interface ModuleOpportunitySource {
  id: string;
  label: string;
  /** Which stored CostOpportunity items belong to this module. */
  matches: (o: CostOpportunity) => boolean;
}

export interface SightlineModule {
  id: ModuleId;
  name: string;
  shortName: string;
  tagline: string;
  icon: string;
  status: ModuleStatus;
  /** Route prefix: every page of the module lives under it. */
  basePath: `/${string}`;
  overviewPath: string;
  settingsPath?: string;
  nav: ModuleNavItem[];
  configSchema: ModuleConfigField[];
  opportunitySources: ModuleOpportunitySource[];
}

const isAiSpend = (o: CostOpportunity) => o.analysis.category === "ai-spend";
const isLlmUsage = (o: CostOpportunity) => typeof o.checkId === "string" && o.checkId.startsWith("llm-usage.");
const isK8s = (o: CostOpportunity) => typeof o.checkId === "string" && o.checkId.startsWith("k8s.");

export const MODULES: readonly SightlineModule[] = [
  {
    id: "aws",
    name: "AWS",
    shortName: "AWS",
    tagline: "Idle, oversized and wasteful AWS resources, plus security and reliability posture.",
    icon: "☁",
    status: "active",
    basePath: "/aws",
    overviewPath: "/aws",
    settingsPath: "/aws/settings",
    nav: [
      { href: "/aws", label: "Overview", icon: "▦" },
      { href: "/aws/costs", label: "Cost explorer", icon: "▤" },
      { href: "/aws/reports", label: "Reports", icon: "▧" },
      { href: "/aws/dashboards", label: "Dashboards", icon: "▩" },
      { href: "/aws/virtual-tags", label: "Virtual tags", icon: "⌗" },
      { href: "/aws/showback", label: "Showback", icon: "◑" },
      { href: "/aws/unit-costs", label: "Unit costs", icon: "÷" },
      { href: "/aws/anomalies", label: "Anomalies", icon: "⚡" },
      { href: "/aws/budgets", label: "Budgets", icon: "◔" },
      { href: "/aws/commitments", label: "Commitments", icon: "⟳" },
      { href: "/aws/network", label: "Network flow cost", icon: "⇄" },
      { href: "/aws/opportunities", label: "Opportunities", icon: "◎" },
      { href: "/aws/findings", label: "Findings", icon: "⚑" },
      { href: "/aws/iac", label: "IaC pull requests", icon: "⎇" },
      { href: "/aws/scans", label: "Scan history", icon: "↻" },
      { href: "/aws/accounts", label: "Accounts", icon: "◫" },
      { href: "/aws/connect", label: "Connect", icon: "＋" },
      { href: "/aws/settings", label: "Settings", icon: "⚙" },
      { href: "/aws/setup", label: "Setup guide", icon: "✚" },
    ],
    configSchema: [
      { key: "connection", label: "Read-only role (SaaS or in-account)", kind: "text", help: "Role ARN + External ID; External ID shown masked." },
      { key: "regions", label: "Regions", kind: "list", envVar: "SIGHTLINE_REGIONS" },
      { key: "scope", label: "Scope (account or organisation)", kind: "select", envVar: "SIGHTLINE_SCOPE" },
      { key: "currency", label: "Currency", kind: "select", envVar: "SIGHTLINE_CURRENCY" },
    ],
    opportunitySources: [{ id: "aws-resources", label: "AWS resource checks", matches: (o) => !isAiSpend(o) && !isK8s(o) }],
  },
  {
    id: "llm",
    name: "LLM & AI spend",
    shortName: "LLM",
    tagline: "Amazon Bedrock spend from your AWS bill, with model-downgrade and caching savings. Provider usage APIs, AI gateways and OpenTelemetry ingest come with Sightline Enterprise.",
    icon: "✦",
    status: "active",
    basePath: "/llm",
    overviewPath: "/llm",
    settingsPath: "/llm/settings",
    nav: [
      { href: "/llm", label: "AI spend", icon: "▦" },
      { href: "/llm/usage", label: "Usage by model & key", icon: "◫" },
      { href: "/llm/reconciliation", label: "Reconciliation", icon: "⇌" },
      { href: "/llm/providers", label: "Providers", icon: "⇄" },
      { href: "/llm/settings", label: "Settings", icon: "⚙" },
      { href: "/llm/setup", label: "Setup guide", icon: "✚" },
    ],
    configSchema: [
      { key: "bedrock", label: "Amazon Bedrock (via the AWS connection)", kind: "text", status: "active" },
      { key: "openai", label: "OpenAI usage (Admin key, read-only)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "anthropic", label: "Anthropic usage (Admin key)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "openrouter", label: "OpenRouter activity (provisioning key)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "litellm", label: "LiteLLM proxy spend logs (viewer key)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "cursor", label: "Cursor usage events (Admin API key)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "fireworks", label: "Fireworks AI rated usage (account id + admin API key)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "baseten", label: "Baseten billing usage summary (API key)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "elevenlabs", label: "ElevenLabs usage analytics (Workspace Analytics key)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "otel", label: "OpenTelemetry ingest (Claude Code, Codex, GenAI, custom apps)", kind: "text", status: "active", edition: "enterprise" },
      { key: "kong", label: "Kong AI Gateway (http-log receiver, ingest token)", kind: "text", status: "active", edition: "enterprise" },
      { key: "cloudflare", label: "Cloudflare AI Gateway analytics (account id + Account Analytics Read token)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "explainer", label: "AI explainer provider + key", kind: "secret", secret: true, status: "active" },
    ],
    opportunitySources: [
      { id: "bedrock", label: "Amazon Bedrock", matches: (o) => isAiSpend(o) && !isLlmUsage(o) },
      { id: "llm-providers", label: "OpenAI, Anthropic, OpenRouter, LiteLLM, Kong AI Gateway, Cloudflare AI Gateway, Cursor, Fireworks AI, Baseten, ElevenLabs, OpenTelemetry", matches: isLlmUsage },
    ],
  },
  {
    id: "kubernetes",
    name: "Kubernetes",
    shortName: "K8s",
    tagline: "Namespace, workload and label cost from OpenCost in your cluster, idle and shared cost, bill reconciliation and request rightsizing.",
    icon: "⎈",
    status: "active",
    basePath: "/kubernetes",
    overviewPath: "/kubernetes",
    settingsPath: "/kubernetes/settings",
    nav: [
      { href: "/kubernetes", label: "Cost allocation", icon: "▦" },
      { href: "/kubernetes/rightsizing", label: "Rightsizing", icon: "◎" },
      { href: "/kubernetes/reconcile", label: "Bill reconciliation", icon: "⇄" },
      { href: "/kubernetes/settings", label: "Settings", icon: "⚙" },
      { href: "/kubernetes/setup", label: "Setup guide", icon: "✚" },
    ],
    configSchema: [
      { key: "opencost", label: "OpenCost API URL per cluster (read-only)", kind: "text", status: "active" },
      { key: "token", label: "Auth proxy token (optional)", kind: "secret", secret: true, envVar: "SIGHTLINE_OPENCOST_TOKEN", status: "active" },
    ],
    opportunitySources: [{ id: "k8s-rightsizing", label: "Kubernetes request rightsizing", matches: isK8s }],
  },
  {
    id: "custom",
    name: "Custom providers",
    shortName: "Custom",
    tagline: "Import any provider's bill as FOCUS 1.x CSV, validated and month-replacing. Native read-only connectors for Datadog, Snowflake, MongoDB Atlas, Databricks, Confluent Cloud, Redis Cloud and New Relic come with Sightline Enterprise.",
    icon: "◧",
    status: "active",
    basePath: "/custom",
    overviewPath: "/custom",
    settingsPath: "/custom/settings",
    nav: [
      { href: "/custom", label: "Providers & imports", icon: "▦" },
      { href: "/custom/settings", label: "Settings", icon: "⚙" },
      { href: "/custom/setup", label: "CSV format", icon: "✚" },
    ],
    configSchema: [
      { key: "providers", label: "Providers (name + billing currency)", kind: "list", status: "active" },
      { key: "imports", label: "FOCUS 1.x CSV uploads (validated, month-replacing)", kind: "text", status: "active" },
      { key: "datadog", label: "Datadog cost connector (API key + application key with usage_read and billing_read)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "snowflake", label: "Snowflake cost connector (key-pair service user with ORGANIZATION_BILLING_VIEWER, or USAGE_VIEWER)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "mongodb-atlas", label: "MongoDB Atlas cost connector (service account or API key with Organization Billing Viewer)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "databricks", label: "Databricks cost connector (service principal with SELECT on system.billing.usage and list_prices, CAN USE on a SQL warehouse)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "confluent", label: "Confluent Cloud cost connector (Cloud API key of a BillingAdmin service account)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "redis-cloud", label: "Redis Cloud cost connector (account key plus the user key of a Viewer API user)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
      { key: "newrelic", label: "New Relic cost connector (User key of a basic user with read access to the usage account)", kind: "secret", secret: true, status: "active", edition: "enterprise" },
    ],
    opportunitySources: [],
  },
  comingSoon("data-warehouse", "Data warehouse", "Data", "▤", "BigQuery and a dedicated warehouse view. Snowflake and Databricks cost by warehouse, user and query tag is available today through the Sightline Enterprise connectors."),
  comingSoon("observability", "Observability spend", "Obs", "◉", "Datadog and log-ingest volume by service, with retention what-ifs. Datadog cost by org, product and tag is available today through the Sightline Enterprise connector."),
];

function comingSoon(id: ModuleId, name: string, shortName: string, icon: string, tagline: string): SightlineModule {
  return {
    id,
    name,
    shortName,
    tagline,
    icon,
    status: "coming-soon",
    basePath: `/${id}`,
    overviewPath: `/${id}`,
    nav: [],
    configSchema: [],
    opportunitySources: [],
  };
}

export const ACTIVE_MODULES = MODULES.filter((m) => m.status === "active");

export function getModule(id: string): SightlineModule | undefined {
  return MODULES.find((m) => m.id === id);
}

/**
 * Home (platform) navigation, shown in the sidebar on platform pages (/app,
 * /setup, /ask, /account, /admin) so the Home module has a proper nav like
 * every module. Admin and account links are filtered by the sidebar.
 */
export const PLATFORM_NAV: readonly ModuleNavItem[] = [
  { href: "/app", label: "Overview", icon: "▦" },
  { href: "/ask", label: "Ask Sightline", icon: "?" },
  { href: "/setup", label: "Set up a module", icon: "✚" },
  { href: "/admin", label: "Admin", icon: "⚙" },
  { href: "/account", label: "Your account", icon: "☺" },
];

export interface SidebarNav {
  /** Heading above the nav (module name, or "Home"). */
  name: string;
  nav: readonly ModuleNavItem[];
}

export const PLATFORM_SIDEBAR_NAV: SidebarNav = { name: "Home", nav: PLATFORM_NAV };

/** Active module whose route space contains `pathname` (null on platform pages). */
export function moduleForPath(pathname: string): SightlineModule | null {
  return ACTIVE_MODULES.find((m) => pathname === m.basePath || pathname.startsWith(`${m.basePath}/`)) ?? null;
}

/** Most specific nav item for a path (so /aws doesn't light up on /aws/findings). */
export function activeNavHref(mod: { nav: readonly ModuleNavItem[] }, pathname: string): string | null {
  const hits = mod.nav.filter((n) => pathname === n.href || pathname.startsWith(`${n.href}/`));
  return hits.sort((a, b) => b.href.length - a.href.length)[0]?.href ?? null;
}

/** First active module that claims the opportunity. */
export function moduleForOpportunity(o: CostOpportunity): SightlineModule | null {
  return ACTIVE_MODULES.find((m) => m.opportunitySources.some((s) => s.matches(o))) ?? null;
}

export function opportunitiesForModule(id: ModuleId, opportunities: CostOpportunity[]): CostOpportunity[] {
  const mod = getModule(id);
  if (!mod || mod.status !== "active") return [];
  return opportunities.filter((o) => mod.opportunitySources.some((s) => s.matches(o)));
}

export interface ModuleTotal {
  id: ModuleId;
  name: string;
  status: ModuleStatus;
  openCount: number;
  potentialMonthlySaving: number;
}

export interface PlatformSummary {
  currency: string;
  potentialMonthlySaving: number;
  modules: ModuleTotal[];
  /** Open opportunities across all modules, ranked by monthly saving. */
  ranked: { moduleId: ModuleId; opportunity: CostOpportunity }[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Cross-module totals; deterministic (saving desc, then id). */
export function summarisePlatform(opportunities: CostOpportunity[], currency = "USD"): PlatformSummary {
  const ranked = opportunities
    .filter(isSavingsOpportunity)
    .flatMap((o) => {
      const m = moduleForOpportunity(o);
      return m ? [{ moduleId: m.id, opportunity: o }] : [];
    })
    .sort(
      (a, b) =>
        b.opportunity.economics.estimatedMonthlySaving - a.opportunity.economics.estimatedMonthlySaving ||
        a.opportunity.id.localeCompare(b.opportunity.id)
    );
  const modules = MODULES.map((m) => {
    const mine = ranked.filter((r) => r.moduleId === m.id);
    return {
      id: m.id,
      name: m.name,
      status: m.status,
      openCount: mine.length,
      potentialMonthlySaving: round2(mine.reduce((s, r) => s + r.opportunity.economics.estimatedMonthlySaving, 0)),
    };
  });
  return {
    currency,
    potentialMonthlySaving: round2(ranked.reduce((s, r) => s + r.opportunity.economics.estimatedMonthlySaving, 0)),
    modules,
    ranked,
  };
}
