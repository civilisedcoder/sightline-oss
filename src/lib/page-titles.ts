/**
 * Unique <title> per page (rendered as "<title> · Sightline" by the root
 * layout's title template). Each app route's layout.tsx exports metadata from here.
 */

export const SITE_NAME = "Sightline";
export const TITLE_TEMPLATE = `%s · ${SITE_NAME}`;

export const PAGE_TITLES = {
  "/app": "Overview",
  "/ask": "Ask Sightline",
  "/aws": "AWS overview",
  "/aws/costs": "AWS cost explorer",
  "/aws/anomalies": "AWS cost anomalies",
  "/aws/virtual-tags": "AWS virtual tags",
  "/aws/showback": "AWS showback",
  "/aws/unit-costs": "AWS unit costs",
  "/aws/reports": "AWS saved reports",
  "/aws/dashboards": "AWS dashboards",
  "/admin": "Admin",
  "/admin/access": "Admin: access and SSO",
  "/admin/notifications": "Admin: notifications",
  "/admin/integrations": "Admin: Jira integration",
  "/admin/schedule": "Admin: schedule",
  "/admin/pricing": "Admin: pricing data",
  "/admin/audit": "Admin: audit log",
  "/admin/users": "Admin: users",
  "/admin/api-keys": "Admin: API keys",
  "/account": "Your account",
  "/about": "About Sightline",
  "/aws/budgets": "AWS budgets",
  "/aws/commitments": "AWS commitments (RI and Savings Plans)",
  "/aws/network": "AWS network flow cost",
  "/aws/opportunities": "AWS cost opportunities",
  "/aws/findings": "AWS findings",
  "/aws/scans": "AWS scan history",
  "/aws/accounts": "AWS accounts",
  "/aws/connect": "Connect AWS",
  "/aws/settings": "AWS settings",
  "/aws/setup": "AWS setup guide",
  "/kubernetes": "Kubernetes cost",
  "/kubernetes/rightsizing": "Kubernetes rightsizing",
  "/kubernetes/reconcile": "Kubernetes bill reconciliation",
  "/kubernetes/settings": "Kubernetes settings",
  "/kubernetes/setup": "Kubernetes setup guide",
  "/custom": "Custom providers",
  "/custom/settings": "Custom providers settings",
  "/custom/setup": "Custom providers CSV format",
  "/llm": "AI spend",
  "/llm/usage": "LLM usage by model and key",
  "/llm/reconciliation": "LLM spend reconciliation",
  "/aws/iac": "IaC pull requests",
  "/aws/iac/connections": "IaC git connections",
  "/aws/iac/audit": "IaC audit trail",
  "/llm/providers": "LLM providers",
  "/llm/settings": "LLM settings",
  "/llm/setup": "LLM setup guide",
  "/setup": "Set up a module",
  "/login": "Log in",
} as const;

export type TitledPath = keyof typeof PAGE_TITLES;

export function fullTitle(path: TitledPath): string {
  return TITLE_TEMPLATE.replace("%s", PAGE_TITLES[path]);
}
