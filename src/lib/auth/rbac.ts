/**
 * Role-based access control: one policy table for every API route, shared by
 * middleware (Edge) and route handlers (Node). Pure, no Node imports.
 *
 * Roles are ordered viewer < editor < admin:
 *  - viewer: read everything except the audit log and admin configuration.
 *  - editor: also runs scans, AI explanations, budgets, Jira tickets, and
 *            manages virtual tags, showback policies, unit metrics and
 *            custom provider imports.
 *  - admin:  also changes connections, setup, notifications, integrations, SSO,
 *            local user accounts, and reads the audit log.
 * A route missing from the table needs admin (default deny), and a test checks
 * that every route file has an entry for each exported method.
 */

export type Role = "viewer" | "editor" | "admin";
/** "api-key": no session; the handler verifies a scoped public API key. */
export type Requirement = Role | "public" | "cron" | "api-key";
export const ROLES: readonly Role[] = ["viewer", "editor", "admin"];
const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3 };

export function isRole(v: unknown): v is Role {
  return typeof v === "string" && (ROLES as readonly string[]).includes(v);
}

export function roleAtLeast(role: Role, min: Role): boolean {
  return RANK[role] >= RANK[min];
}

type Methods = Partial<Record<"GET" | "POST" | "PUT" | "PATCH" | "DELETE", Requirement>>;

/** Route pattern → required role per method. `[x]` segments match one path segment. */
export const API_POLICY: Record<string, Methods> = {
  "/api/auth/login": { POST: "public" },
  // First-run: creates the first admin only while none exists (atomic), then 409.
  "/api/auth/setup": { GET: "public", POST: "public" },
  "/api/auth/mfa/verify": { POST: "public" },
  "/api/auth/logout": { POST: "public" },
  "/api/auth/oidc/login": { GET: "public" },
  "/api/auth/oidc/callback": { GET: "public" },
  "/api/auth/saml/login": { GET: "public" },
  "/api/auth/saml/acs": { POST: "public" },
  "/api/auth/saml/metadata": { GET: "public" },
  "/api/auth/me": { GET: "viewer" },
  // Version, edition and update status (licensee and update source/errors only for admins).
  "/api/about": { GET: "viewer" },
  "/api/admin/updates/check": { POST: "admin" },
  // Price data: sources, versions, sync now and rollback.
  "/api/admin/pricing": { GET: "admin" },
  "/api/admin/pricing/sync": { POST: "admin" },
  "/api/admin/pricing/restore": { POST: "admin" },
  "/api/cron/run": { POST: "cron" },
  "/api/health": { GET: "public" },
  "/api/v1/openapi.json": { GET: "public" },
  "/api/v1/me": { GET: "api-key" },
  "/api/v1/version": { GET: "api-key" },
  "/api/v1/filters/validate": { GET: "api-key", POST: "api-key" },
  "/api/v1/scans/latest": { GET: "api-key" },
  "/api/v1/opportunities": { GET: "api-key" },
  "/api/v1/iac/changes": { GET: "api-key" },
  "/api/v1/reports": { GET: "api-key", POST: "api-key" },
  "/api/v1/reports/[id]": { GET: "api-key", PUT: "api-key", DELETE: "api-key" },
  "/api/v1/virtual-tags": { GET: "api-key", POST: "api-key" },
  "/api/v1/virtual-tags/[id]": { GET: "api-key", PUT: "api-key", DELETE: "api-key" },
  "/api/v1/budgets": { GET: "api-key", POST: "api-key" },
  "/api/v1/budgets/[id]": { GET: "api-key", PUT: "api-key", DELETE: "api-key" },
  "/api/v1/dashboards": { GET: "api-key", POST: "api-key" },
  "/api/v1/dashboards/[id]": { GET: "api-key", PUT: "api-key", DELETE: "api-key" },
  "/api/v1/notification-channels": { GET: "api-key", POST: "api-key" },
  "/api/v1/notification-channels/[id]": { GET: "api-key", PUT: "api-key", DELETE: "api-key" },
  "/api/v1/notification-rules": { GET: "api-key", POST: "api-key" },
  "/api/v1/notification-rules/[id]": { GET: "api-key", PUT: "api-key", DELETE: "api-key" },
  "/api/v1/custom-providers": { GET: "api-key", POST: "api-key" },
  "/api/v1/custom-providers/[id]": { GET: "api-key", PUT: "api-key", DELETE: "api-key" },
  "/api/v1/custom-providers/[id]/imports": { GET: "api-key", POST: "api-key", DELETE: "api-key" },
  "/api/v1/saas-connections": { GET: "api-key" },
  "/api/v1/saas-connections/[id]/workloads": { GET: "api-key" },
  "/api/v1/saas-connections/[id]/cost-by-tag": { GET: "api-key" },
  "/api/v1/unit-metrics": { GET: "api-key", POST: "api-key" },
  "/api/v1/unit-metrics/[id]": { GET: "api-key", PUT: "api-key", DELETE: "api-key" },
  "/api/v1/unit-metrics/[id]/points": { GET: "api-key", POST: "api-key", DELETE: "api-key" },
  "/api/v1/metric-connections": { GET: "api-key" },
  "/api/v1/gross-margin": { GET: "api-key" },
  "/api/v1/llm-usage": { GET: "api-key" },
  "/api/v1/llm-usage/reconciliation": { GET: "api-key" },
  "/api/v1/ask": { POST: "api-key" },
  "/api/mcp": { POST: "api-key" },
  "/api/admin/api-keys": { GET: "admin", POST: "admin" },
  "/api/admin/api-keys/[id]": { DELETE: "admin" },

  // Ask Sightline: read-only questions over deterministic data. POST because the question is a body, not a change.
  "/api/ask": { GET: "viewer", POST: "viewer" },
  "/api/ai-spend": { GET: "viewer" },
  "/api/ai-spend/scenarios": { POST: "viewer" }, // pure what-if maths, no side effects
  "/api/aws/anomalies": { GET: "viewer" },
  "/api/aws/budgets": { GET: "viewer", POST: "editor", DELETE: "editor" },
  "/api/aws/commitments": { GET: "viewer" },
  "/api/aws/costs": { GET: "viewer" },
  "/api/aws/network-flow": { GET: "viewer" },
  "/api/aws/cur/test": { POST: "admin" },
  "/api/connect": { GET: "viewer", POST: "admin", DELETE: "admin" },
  "/api/llm-config": { GET: "viewer", PUT: "admin" },
  "/api/opportunities/[id]/explain": { POST: "editor" },
  "/api/scan": { GET: "viewer", POST: "editor" },
  "/api/scan/export": { GET: "viewer" },
  "/api/scan/latest": { GET: "viewer" },
  "/api/scan/runs": { GET: "viewer" },
  "/api/setup": { GET: "viewer" },
  "/api/setup/[module]": { GET: "viewer", PUT: "admin" },
  "/api/setup/[module]/external-id": { POST: "admin" },
  "/api/setup/[module]/role-kit": { GET: "admin" },
  "/api/setup/[module]/role-template": { GET: "admin" },
  "/api/setup/[module]/scan": { POST: "editor" },
  "/api/setup/[module]/test": { POST: "admin" },

  "/api/jira/issues": { GET: "viewer", POST: "editor" },
  "/api/admin/access": { GET: "admin", PUT: "admin" },
  "/api/admin/audit": { GET: "admin" },
  "/api/admin/jira": { GET: "admin", PUT: "admin" },
  "/api/admin/licence": { GET: "admin" },
  "/api/admin/jira/test": { POST: "admin" },
  "/api/admin/notifications": { GET: "admin", PUT: "admin" },
  "/api/admin/notifications/test": { POST: "admin" },
  "/api/admin/schedule": { GET: "admin" },
  "/api/admin/users": { GET: "admin", POST: "admin" },
  "/api/admin/users/[id]": { PATCH: "admin", DELETE: "admin" },
  "/api/auth/password": { POST: "viewer" },
  "/api/auth/mfa": { GET: "viewer" },
  "/api/auth/mfa/setup": { POST: "viewer" },
  "/api/auth/mfa/enable": { POST: "viewer" },
  "/api/auth/mfa/disable": { POST: "viewer" },
  "/api/auth/mfa/recovery-codes": { POST: "viewer" },

  // Virtual tags. Order matters: fixed paths before [id].
  "/api/virtual-tags": { GET: "viewer", POST: "editor" },
  "/api/virtual-tags/preview": { POST: "editor" },
  "/api/virtual-tags/[id]": { GET: "viewer", PUT: "editor", DELETE: "editor" },
  "/api/allocation": { GET: "viewer", POST: "editor" },
  "/api/allocation/[id]": { GET: "viewer", PUT: "editor", DELETE: "editor" },
  "/api/allocation/[id]/showback": { GET: "viewer" },
  "/api/unit-metrics": { GET: "viewer", POST: "editor" },
  "/api/unit-metrics/[id]": { GET: "viewer", PUT: "editor", DELETE: "editor" },
  "/api/unit-metrics/[id]/points": { GET: "viewer", POST: "editor", DELETE: "editor" },
  "/api/unit-metrics/[id]/sync": { POST: "editor" },
  "/api/unit-costs": { GET: "viewer" },
  "/api/gross-margin": { GET: "viewer" },
  // Business metric connections (Datadog metrics, Metronome). Keys are admin-only.
  "/api/metric-connections": { GET: "viewer", POST: "admin" },
  "/api/metric-connections/[id]": { PUT: "admin", DELETE: "admin" },
  "/api/metric-connections/[id]/test": { POST: "admin" },
  // Custom providers (FOCUS CSV imports of SaaS bills).
  "/api/custom-providers": { GET: "viewer", POST: "editor" },
  "/api/custom-providers/[id]": { GET: "viewer", PUT: "editor", DELETE: "editor" },
  "/api/custom-providers/[id]/imports": { GET: "viewer", POST: "editor", DELETE: "editor" },
  // Native SaaS cost connectors (Datadog, Snowflake, MongoDB Atlas, Databricks, Confluent Cloud, Redis Cloud, New Relic). Keys are admin-only; a sync is a read, so editors may run it.
  "/api/saas-connections": { GET: "viewer", POST: "admin" },
  "/api/saas-connections/[id]": { PUT: "admin", DELETE: "admin" },
  "/api/saas-connections/[id]/test": { POST: "admin" },
  "/api/saas-connections/[id]/sync": { POST: "editor" },
  "/api/saas-connections/[id]/workloads": { GET: "viewer" },
  "/api/saas-connections/[id]/cost-by-tag": { GET: "viewer" },

  // Kubernetes (OpenCost, read-only). Cluster connections are admin-only.
  "/api/k8s/clusters": { GET: "viewer", POST: "admin" },
  "/api/k8s/clusters/[id]": { PUT: "admin", DELETE: "admin" },
  "/api/k8s/clusters/[id]/test": { POST: "admin" },
  "/api/k8s/costs": { GET: "viewer" },
  "/api/k8s/reconcile": { GET: "viewer" },
  "/api/k8s/rightsizing": { GET: "viewer" },
  "/api/llm-usage": { GET: "viewer" },
  "/api/llm-usage/reconciliation": { GET: "viewer" },
  "/api/llm-usage/sources": { GET: "viewer", POST: "admin" },
  "/api/llm-usage/sources/[id]": { PUT: "admin", DELETE: "admin" },
  "/api/llm-usage/sources/[id]/test": { POST: "admin" },
  "/api/llm-usage/telemetry": { GET: "viewer", POST: "admin" },
  "/api/llm-usage/telemetry/[id]": { DELETE: "admin" },
  "/api/llm-usage/telemetry/[id]/rotate": { POST: "admin" },
  // Ingest token is checked in the handler. No session.
  "/api/otlp/v1/[signal]": { POST: "public" },
  // Kong AI Gateway http-log receiver. Kong connection token checked in the handler.
  "/api/kong/v1/log": { POST: "public" },
  // IaC agent (draft PRs into customer repos). Everything that touches a
  // connection, a repo setting or the kill switch is admin; the audit is admin.
  "/api/iac/settings": { GET: "viewer", PUT: "admin" },
  "/api/iac/connections": { GET: "viewer" },
  "/api/iac/connections/github/manifest": { POST: "admin" },
  "/api/iac/connections/github/callback": { GET: "admin" },
  "/api/iac/connections/github/installed": { GET: "admin" },
  "/api/iac/connections/bitbucket": { POST: "admin" },
  "/api/iac/connections/gitlab": { POST: "admin" },
  "/api/iac/connections/bitbucket-dc": { POST: "admin" },
  "/api/iac/connections/[id]": { DELETE: "admin" },
  "/api/iac/connections/[id]/sync": { POST: "admin" },
  "/api/iac/repos": { GET: "viewer" },
  "/api/iac/repos/[id]": { PUT: "admin" },
  "/api/iac/repos/[id]/protection": { POST: "admin" },
  "/api/iac/repos/[id]/candidates": { GET: "viewer" },
  "/api/iac/repos/[id]/preview": { POST: "editor" },
  "/api/iac/repos/[id]/propose": { POST: "admin" },
  "/api/iac/repos/[id]/batch/preview": { POST: "editor" },
  "/api/iac/repos/[id]/batch/propose": { POST: "admin" },
  "/api/iac/changes": { GET: "viewer" },
  "/api/iac/changes/refresh": { POST: "admin" },
  "/api/iac/changes/verify": { POST: "admin" },
  "/api/iac/audit": { GET: "admin" },
  "/api/reports": { GET: "viewer", POST: "editor" },
  "/api/reports/[id]": { GET: "viewer", PUT: "editor", DELETE: "editor" },
  "/api/reports/[id]/send": { POST: "editor" },
  "/api/reports/[id]/annotations": { GET: "viewer", POST: "editor" },
  "/api/reports/[id]/annotations/[annotationId]": { DELETE: "editor" },
  "/api/dashboards": { GET: "viewer", POST: "editor" },
  "/api/dashboards/[id]": { GET: "viewer", PUT: "editor", DELETE: "editor" },
  "/api/reports/[id]/pdf": { GET: "viewer" },
  "/api/dashboards/[id]/pdf": { GET: "viewer" },
  // Share links publish data outside Sightline, so only admins create, refresh or revoke them.
  "/api/dashboards/[id]/shares": { GET: "admin", POST: "admin" },
  "/api/dashboards/[id]/shares/[shareId]": { PUT: "admin", DELETE: "admin" },
  // Public: the handler resolves the share token (frozen snapshot, no cost queries).
  "/api/share/[token]/pdf": { GET: "public" },
  "/api/notifications/channels": { GET: "editor" },
};

const COMPILED = Object.entries(API_POLICY).map(([pattern, methods]) => ({
  pattern,
  re: new RegExp(`^${pattern.replace(/\[[^\]]+\]/g, "[^/]+")}$`),
  methods,
}));

function normalise(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, "") || "/" : p;
}

/** Required role for an API call. Unknown routes or methods need admin. */
export function requiredRole(pathname: string, method: string): Requirement {
  const path = normalise(pathname);
  const m = (method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase()) as keyof Methods;
  const hit = COMPILED.find((c) => c.re.test(path));
  return hit?.methods[m] ?? "admin";
}

/** Routes the middleware lets through without a session (handlers verify their own tokens). */
export function isUnauthenticatedApi(pathname: string, method: string): boolean {
  const r = requiredRole(pathname, method);
  return r === "public" || r === "cron" || r === "api-key";
}
