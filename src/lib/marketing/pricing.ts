/**
 * Public commercial pricing model for the marketing site.
 *
 * Sightline is open core: an AGPL-3.0 Community edition and an Enterprise
 * licence key that unlocks the ee/ features (see docs/design/open-core.md).
 * Both run in the customer's AWS account. Pricing is flat per organisation (or
 * free Community), never a percentage of tracked cloud spend and never capped
 * by how much AWS you have under management.
 * Dollar amounts for paid commercial support are quoted, not published here —
 * inventing list prices would pre-empt a product decision.
 */

export type PricingTierId = "community" | "commercial";

export type PricingTier = {
  id: PricingTierId;
  name: string;
  eyebrow: string;
  price: string;
  priceNote: string;
  summary: string;
  featured?: boolean;
  cta: { href: string; label: string; primary?: boolean };
  includes: string[];
};

export type PricingCompareRow = {
  label: string;
  sightline: string;
  hosted: string;
};

/** GitHub issues is the only contact path we publish (no invented sales email). */
export const PRICING_CONTACT_HREF = "https://github.com/civilisedcoder/sightline-oss/issues/new";

export const PRICING_TIERS: readonly PricingTier[] = [
  {
    id: "community",
    name: "Community",
    eyebrow: "Self-hosted",
    price: "Free forever",
    priceNote: "You pay AWS for the small footprint of the scanner, CUR/Athena and your own LLM keys — not Sightline.",
    summary: "Run the full product in your own AWS account. Unlimited tracked spend. No vendor role into your account.",
    featured: true,
    cta: { href: "/#deploy", label: "Deploy in your account", primary: true },
    includes: [
      "Open source under AGPL-3.0",
      "Deploy with CloudFormation or Terraform in your account",
      "Multi-account and multi-region AWS cost + security scans",
      "CUR / Cost Explorer explorer, reports, dashboards, budgets, anomalies, commitments",
      "Network flow cost: data transfer by VPC, subnet, ENI and path from your VPC Flow Logs",
      "Virtual tags, showback, unit costs, Kubernetes (OpenCost), FOCUS CSV custom providers",
      "Amazon Bedrock AI spend from your AWS bill",
      "Terraform plan-cost GitHub Action / Bitbucket step",
      "Local users, MFA, RBAC, audit log",
      "Read-only public API, MCP server, filter language and Terraform provider",
      "Support via GitHub issues",
    ],
  },
  {
    id: "commercial",
    name: "Enterprise",
    eyebrow: "Flat per organisation",
    price: "Talk to us",
    priceNote: "Quoted as a flat fee per organisation — never a % of your cloud bill, never capped by tracked spend.",
    summary: "Community plus the enterprise features, unlocked with a licence key. Still runs in your account.",
    cta: { href: PRICING_CONTACT_HREF, label: "Open a GitHub issue" },
    includes: [
      "Everything in Community",
      "OIDC / SAML SSO",
      "Ask Sightline: plain-English cost questions",
      "IaC agent: review-only savings pull requests",
      "AI vendor spend: OpenAI, Anthropic, Cursor, AI gateways and OpenTelemetry, reconciled to invoices",
      "SaaS cost connectors: Datadog, Snowflake, MongoDB Atlas, Databricks, Confluent Cloud, Redis Cloud and New Relic, with per-query cost and cost by tag",
      "Gross margin and Jira integration",
      "Priority response and help with SSO, CUR 2.0 / Athena and least-privilege role design",
      "Licence key verified offline: no phone-home, credentials and billing data stay with you",
    ],
  },
] as const;

/** Side-by-side positioning vs typical hosted FinOps (spend-capped SaaS). */
export const PRICING_COMPARE: readonly PricingCompareRow[] = [
  {
    label: "Pricing basis",
    sightline: "Free Community, or flat fee per organisation",
    hosted: "Tiered by monthly tracked cloud spend",
  },
  {
    label: "Tracked-spend limit",
    sightline: "None — scan every account and region you point at",
    hosted: "Published plans cap at roughly $2.5k–$20k/mo of spend",
  },
  {
    label: "Where billing and resource data lives",
    sightline: "Stays in your AWS account",
    hosted: "Copied to the vendor's SaaS",
  },
  {
    label: "Who holds the scanner role",
    sightline: "Only you (role assumed inside your account)",
    hosted: "Vendor account via cross-account role",
  },
  {
    label: "AI / LLM",
    sightline: "Bring your own key (Bedrock, OpenAI, OpenRouter) or none",
    hosted: "Vendor's models and enrichment paths",
  },
  {
    label: "Turning it off",
    sightline: "Delete the stack — nothing left at a vendor",
    hosted: "Revoke the role and ask the vendor to delete data",
  },
] as const;

export const PRICING_FAQ: readonly { q: string; a: string }[] = [
  {
    q: "Is Community really free with no tracked-spend cap?",
    a: "Yes. Community is the self-hosted product with no Sightline fee and no limit on how much AWS spend you analyse. The only costs are the AWS resources the stack uses (for example Athena queries over your CUR) and any LLM provider you choose for explanations.",
  },
  {
    q: "Why not price as a percentage of cloud spend?",
    a: "Sightline's job is to lower your bill. Taxing you on tracked spend would work against that, and it punishes growth. A flat organisation fee (or free Community) keeps the incentive aligned.",
  },
  {
    q: "What does Enterprise cost?",
    a: "It is quoted per organisation as a flat fee. We do not publish a list price here so we do not invent one — open a GitHub issue describing your org size and deploy mode (SaaS assume-role or fully in-account) and we will reply with a quote.",
  },
  {
    q: "What needs an Enterprise licence?",
    a: "OIDC/SAML SSO, Ask Sightline, the IaC agent, AI vendor spend, the SaaS cost connectors, gross margin and Jira. The AWS scans, cost explorer, budgets, anomalies, the read-only API, MCP and the Terraform provider stay free in Community, with no tracked-spend limit.",
  },
  {
    q: "Is there a hosted SaaS edition of Sightline?",
    a: "The product is designed to run in your account (or with a customer-created read-only role). There is no multi-tenant Sightline SaaS that holds your billing data. That is the point of the in-account model.",
  },
] as const;

export function getPricingTier(): readonly PricingTier[] {
  return PRICING_TIERS;
}

export function getPricingCompare(): readonly PricingCompareRow[] {
  return PRICING_COMPARE;
}
