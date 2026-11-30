/** Explicit publication allowlist. Never resolve a request path on disk. */
export const DOCS = [
  { slug: "quickstart", title: "Quickstart", file: "docs/quickstart.md", group: "Start here" },
  { slug: "architecture", title: "Architecture", file: "docs/architecture.md", group: "Start here" },
  { slug: "faq", title: "FAQ", file: "docs/faq.md", group: "Start here" },
  { slug: "comparison", title: "How Sightline compares", file: "docs/comparison.md", group: "Start here" },
  { slug: "user-guide", title: "User Guide", file: "docs/user-guide.md", group: "Start here" },
  { slug: "developer-guide", title: "Developer Guide", file: "docs/developer-guide.md", group: "Start here" },
  { slug: "api", title: "API reference", file: "docs/api-reference.md", group: "Developer reference" },
  { slug: "permissions", title: "AWS permissions", file: "docs/permissions.md", group: "Developer reference" },
  { slug: "mcp", title: "MCP server", file: "docs/mcp.md", group: "Developer reference" },
  { slug: "filter-language", title: "Filter language", file: "docs/filter-language.md", group: "Developer reference" },
  { slug: "configuration", title: "Environment reference", file: "docs/configuration.md", group: "Developer reference" },
  { slug: "operations", title: "Operator runbook", file: "docs/operations/runbook.md", group: "Developer reference" },
  { slug: "aws-connection", title: "Connecting AWS", file: "docs/connect-setup.md", group: "Task guides" },
  { slug: "organizations", title: "AWS Organizations", file: "docs/organizations.md", group: "Task guides" },
  { slug: "cur", title: "CUR and Athena setup", file: "deploy/in-account/cur/README.md", group: "Task guides" },
  { slug: "network-flow-cost", title: "Network flow cost", file: "docs/network-flow-cost.md", group: "Task guides" },
  { slug: "network-flow-permissions", title: "Network flow permissions", file: "deploy/in-account/network-flow/README.md", group: "Task guides" },
  { slug: "bedrock-invocation-logs", title: "Bedrock request attribution", file: "docs/bedrock-invocation-logs.md", group: "Task guides" },
  { slug: "exports-and-sharing", title: "PDF exports and sharing", file: "docs/exports-and-sharing.md", group: "Task guides" },
  { slug: "terraform-provider", title: "Terraform provider", file: "docs/terraform-provider.md", group: "Task guides" },
  { slug: "terraform-provider-setup", title: "Provider build and schemas", file: "terraform-provider-sightline/README.md", group: "Task guides" },
  { slug: "terraform-pr-cost", title: "Terraform PR cost Action", file: "docs/terraform-pr-cost.md", group: "Task guides" },
  { slug: "floci", title: "Floci simulator tests", file: "docs/testing/floci.md", group: "Testing" },
] as const;

export function docBySlug(slug: string) { return DOCS.find((d) => d.slug === slug); }
