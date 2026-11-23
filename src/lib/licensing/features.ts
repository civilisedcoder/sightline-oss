/**
 * Open-core feature catalog (AGPL-3.0 core). Pure: no Next or Node imports, so
 * the proxy, route handlers, MCP and the scheduler share one table and it is
 * unit-tested.
 *
 * Everything NOT listed here is core and always on. Each enterprise feature
 * lists the URL prefixes (app pages and APIs, including /api/v1 and ingest
 * endpoints) and MCP tools it owns; the code lives under ee/ (see
 * docs/design/open-core.md).
 */

export const EE_FEATURES = ["sso", "ask", "iac-agent", "ai-vendors", "saas-connectors", "gross-margin", "jira"] as const;
export type EeFeature = (typeof EE_FEATURES)[number];

export interface EeFeatureInfo {
  id: EeFeature;
  name: string;
  summary: string;
  /** Path prefixes (exact match or followed by "/"). */
  paths: readonly string[];
  mcpTools: readonly string[];
}

export const EE_CATALOG: Record<EeFeature, EeFeatureInfo> = {
  sso: {
    id: "sso",
    name: "SSO (OIDC and SAML)",
    summary: "Sign in with Okta, Entra ID, Google Workspace or any OIDC / SAML 2.0 identity provider.",
    paths: ["/api/auth/oidc", "/api/auth/saml"],
    mcpTools: [],
  },
  ask: {
    id: "ask",
    name: "Ask Sightline",
    summary: "Plain-English cost questions answered from checked query plans.",
    paths: ["/ask", "/api/ask", "/api/v1/ask"],
    mcpTools: ["ask_sightline", "query_costs"],
  },
  "iac-agent": {
    id: "iac-agent",
    name: "IaC agent",
    summary: "Review-only pull requests that apply savings in Terraform, CloudFormation, CDK and Kubernetes repos.",
    paths: ["/aws/iac", "/api/iac", "/api/v1/iac"],
    mcpTools: ["list_iac_changes"],
  },
  "ai-vendors": {
    id: "ai-vendors",
    name: "AI vendor spend",
    summary: "OpenAI, Anthropic, Cursor, AI gateways and OpenTelemetry usage, reconciled to invoices.",
    paths: ["/llm/usage", "/llm/providers", "/llm/reconciliation", "/api/llm-usage", "/api/v1/llm-usage", "/api/otlp", "/api/kong"],
    mcpTools: ["get_llm_usage", "get_llm_reconciliation"],
  },
  "saas-connectors": {
    id: "saas-connectors",
    name: "SaaS cost connectors",
    summary: "Native Datadog, Snowflake, MongoDB Atlas, Databricks, Confluent, Redis Cloud and New Relic billing, per-query cost and cost by tag; Datadog-metrics and Metronome metric imports.",
    paths: ["/api/saas-connections", "/api/v1/saas-connections", "/api/metric-connections", "/api/v1/metric-connections"],
    mcpTools: ["list_saas_connections", "warehouse_workloads", "datadog_cost_by_tag", "list_metric_connections"],
  },
  "gross-margin": {
    id: "gross-margin",
    name: "Gross margin",
    summary: "Revenue against cost by product, customer or team.",
    paths: ["/api/gross-margin", "/api/v1/gross-margin"],
    mcpTools: ["get_gross_margin"],
  },
  jira: {
    id: "jira",
    name: "Jira integration",
    summary: "Create and track Jira issues from opportunities and anomalies.",
    paths: ["/api/jira", "/api/admin/jira"],
    mcpTools: [],
  },
};

export function isEeFeature(v: unknown): v is EeFeature {
  return typeof v === "string" && (EE_FEATURES as readonly string[]).includes(v);
}

function normalise(pathname: string): string {
  const p = pathname.replace(/\/{2,}/g, "/");
  return p.length > 1 ? p.replace(/\/+$/, "") || "/" : p;
}

/** The enterprise feature that owns a request path, or null for core paths. */
export function eeFeatureForPath(rawPathname: string): EeFeature | null {
  let pathname = normalise(rawPathname);
  try {
    pathname = normalise(decodeURIComponent(pathname));
  } catch {
    // Malformed escapes: match on the raw path (Next will 400 it anyway).
  }
  pathname = pathname.toLowerCase();
  for (const f of EE_FEATURES) {
    if (EE_CATALOG[f].paths.some((p) => pathname === p || pathname.startsWith(p + "/"))) return f;
  }
  return null;
}

/** The enterprise feature that owns an MCP tool, or null for core tools. */
export function eeFeatureForTool(name: string): EeFeature | null {
  for (const f of EE_FEATURES) if (EE_CATALOG[f].mcpTools.includes(name)) return f;
  return null;
}
