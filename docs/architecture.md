# Architecture

Sightline is a single Next.js 16 / React 19 TypeScript application with a file or Postgres store. It runs in your own environment (laptop, container, ECS, EKS, a VM) and reads your AWS account with temporary, read-only credentials.

```mermaid
flowchart LR
  subgraph You["Your AWS account(s)"]
    RO["Read-only IAM role<br/>(External ID)"]
    APIs["EC2, ELB, RDS, ECS, EKS, S3, IAM,<br/>CloudWatch, Cost Explorer, CUR/Athena, Bedrock"]
    RO --> APIs
  end
  subgraph App["Sightline (self-hosted)"]
    Scan["Scan engine<br/>accounts × regions"]
    Checks["Deterministic checks<br/>and economics"]
    Store[("File store or Postgres")]
    UI["Web app"]
    API["REST v1 + OpenAPI"]
    MCP["MCP server"]
    AI["Optional AI explainer<br/>(your key)"]
    Scan --> Checks --> Store
    Store --> UI & API & MCP
    Store -. explains, never calculates .-> AI
  end
  Scan -- "sts:AssumeRole + read calls" --> RO
  TF["Terraform provider"] --> API
  GHA["Plan-cost GitHub Action"] -. "independent CI estimator" .- TF
```

## Request path

1. **Gate.** `src/proxy.ts` classifies every path (`src/lib/auth/route-access.ts`): public pages (`/` redirect, first-run `/setup/admin`, docs and API explorer, share links, health), scoped-key APIs (`/api/v1`, `/api/mcp`), and everything else behind a session. Handlers re-check access with the same default-deny RBAC table (`src/lib/auth/rbac.ts`).
2. **Scan.** The runner resolves credentials (in-account, or AssumeRole with an External ID), fans out over accounts and regions with bounded concurrency, and isolates failures per account and region. Each check returns typed findings and cost opportunities.
3. **Economics.** Savings come from Cost Explorer, CUR via Athena, or verified list prices, in code. The optional AI layer receives minimised, stored results and its output is checked so it cannot change a figure.
4. **Store.** Scan runs and results, settings, audit log (hash-chained) and rate limits go to Postgres when `DATABASE_URL` is set, otherwise to files under `.data/`. Stored secrets are sealed with KMS or a local AES-256-GCM key.
5. **Serve.** The web app, the scoped REST API (described by OpenAPI 3.1), the MCP server, the Terraform provider and dashboard share links read the same store.

## Editions

The open-source **Community** edition is this repository (AGPL-3.0-only) and is the complete AWS product. **Enterprise** features (SSO, Ask Sightline, the IaC agent, AI vendor spend beyond Bedrock, SaaS cost connectors, gross margin, Jira) plug in through a narrow seam in `src/lib/plugins` and are not part of this repository; Community builds leave them out entirely. Details: [open core](design/open-core.md).

## Where to go next

- Code map, build, security model and extension points: [Developer Guide](developer-guide.md)
- Exact AWS permissions: [Permissions](permissions.md)
- Production operations: [Operator runbook](operations/runbook.md)
