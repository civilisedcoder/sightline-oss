# Open core: Sightline Community and Sightline Enterprise

Sightline is open core:

- **Community** (this repository): everything here, under [AGPL-3.0-only](../../LICENSE).
- **Enterprise**: extra features under a commercial licence, available hosted or self-hosted through [SignalCost](https://signalcost.com). Its code (the `ee/` directory in the private source repository) is not published; this repository builds, lints, typechecks and passes its tests without it (`npm run check:oss`).

Paths below that start with `ee/` refer to that Enterprise code.

## 1. The split

The line is: **your AWS bill, the AWS-native analysis of it, and the platform
basics (security, API, automation) are core. Third-party data sources,
AI-driven automation and enterprise identity are paid.** A credible open-source
FinOps tool has to do the AWS job end to end on its own; the paid edition adds
reach (more data sources), leverage (agents) and enterprise integration.

| Area | Edition | Where |
|---|---|---|
| Read-only AWS scans, opportunities (CostOpportunity), security posture | Community | `src/lib/scan-engine`, `src/lib/aws` |
| CUR / Cost Explorer explorer, reports, dashboards, PDF exports, share links | Community | `src/lib/cost-data`, `reports`, `exports` |
| Multi-account / multi-region, Organizations | Community | `src/lib/setup`, `connect` |
| Budgets, anomaly detection (AWS Cost Anomaly Detection + deterministic detector), Slack / email / webhook alerts, digest | Community | `budgets`, `anomalies`, `notify`, `scheduler` |
| Commitments (recommend-only), network flow cost, Kubernetes (OpenCost) | Community | `commitments`, `network-flow`, `k8s` |
| Virtual tags, showback, unit costs (CSV, API, CloudWatch metrics) | Community | `allocation`, `unit-costs` |
| FOCUS CSV custom providers | Community | `src/lib/custom-providers` |
| Amazon Bedrock AI spend (from the AWS bill) and LLM list-price tables | Community | `src/lib/ai-spend`, `src/lib/llm-prices` |
| Filter language, public API, MCP server, Terraform provider | Community | `filter-lang`, `public-api`, `terraform-provider-sightline` |
| Terraform plan-cost GitHub Action / Bitbucket step | Community | `src/lib/plan-cost`, `actions/` |
| Local users, MFA, RBAC (viewer / editor / admin), audit log, encryption at rest | Community | `src/lib/auth`, `security`, `platform` |
| Floci / AWS-emulator test suites | Community (core suite); the Enterprise suite lives in `ee/test/floci` | `src/test/floci` |
| **SSO (OIDC, SAML)** | Enterprise `sso` | `ee/lib/sso` |
| **Ask Sightline** (`/ask`, `ask_sightline`, `query_costs`) | Enterprise `ask` | `ee/lib/ask` |
| **IaC agent** (review-only PRs, hosts, codemods, verification) | Enterprise `iac-agent` | `ee/lib/iac` |
| **AI vendor spend** (OpenAI, Anthropic, Cursor, Fireworks, Baseten, ElevenLabs, OpenRouter, LiteLLM, Kong, Cloudflare, OTLP) and reconciliation | Enterprise `ai-vendors` | `ee/lib/llm-usage` |
| **SaaS cost connectors** (Datadog, Snowflake, MongoDB Atlas, Databricks, Confluent, Redis Cloud, New Relic), per-query cost, Datadog cost by tag, Datadog-metrics / Metronome metric imports | Enterprise `saas-connectors` | `ee/lib/saas-connectors`, `ee/lib/metric-imports` |
| **Gross margin** | Enterprise `gross-margin` | `ee/lib/gross-margin` |
| **Jira** | Enterprise `jira` | `ee/lib/jira` |

Why the line is where it is:

- **Anomaly alerts stay core; Jira is paid.** Anomaly detection reads AWS's own
  (free) Cost Anomaly Detection plus a deterministic detector, and alerts go
  through the core notification channels. Without it the core is not a usable
  FinOps tool. Jira is an enterprise workflow integration.
- **RBAC, MFA and the audit log stay core.** They are security controls used by
  every route; paywalling them would weaken free deployments, against the
  "don't loosen security" rule. Only SSO is paid (the usual open-core line). Some
  buyers dislike an "SSO tax"; moving SSO to core later is a one-line catalog
  change.
- **Bedrock AI spend stays core** because it is AWS bill data, and the core scan
  engine uses it. Third-party AI vendors are paid.
- **FOCUS CSV import stays core** (open standard, no vendor API); native SaaS
  connectors are paid. Per-query cost and cost by tag are features of those
  connectors, so they share the `saas-connectors` flag.
- **The Terraform plan-cost Action stays core.** Infracost's equivalent is open
  source; a free CI step is the adoption funnel. The IaC *agent* that opens PRs
  is paid.

## 2. How the gate works

- **Catalog** (`src/lib/licensing/features.ts`, core): each Enterprise feature
  lists the app pages, API prefixes (including `/api/v1/*` and the OTLP / Kong
  ingest endpoints) and MCP tools it owns. Everything not listed is core.
- **Licence key**: a compact JWT signed with Ed25519 (`alg: EdDSA`, `typ:
  sightline-licence+jwt`, `kid`), claims `iss: sightline-licensing`, `aud:
  sightline`, `sub` (customer id), `jti`, `iat`, `nbf`, `exp`, `tier`,
  `features` (ids or `["*"]`), optional `maxAccounts` (recorded; not enforced
  yet). Verified offline against the public keys in
  `src/lib/licensing/public-keys.ts`: no network call, no phone-home. There is
  deliberately no env override for the public key. Unknown feature ids are
  ignored so old builds accept new licences.
- **Configuration**: `SIGHTLINE_LICENSE_KEY` or `SIGHTLINE_LICENSE_FILE`.
  Missing, malformed, wrongly signed, not-yet-valid or expired keys enable
  nothing (fail closed). The key is never logged or returned;
  `GET /api/admin/licence` (admin) shows state, licensee, expiry and features.
- **Enforcement points** (each only ever adds a denial; none grants access):
  - `src/proxy.ts` runs the check **before** the public-route and auth checks,
    so token-authenticated paths (API keys, OTLP, Kong, SSO callbacks) are
    covered too. APIs get HTTP 402 `{"error":"Enterprise feature"}`; pages
    redirect to `/pricing?feature=<id>`, which explains what is locked. A
    licence never bypasses login or RBAC (tested).
  - MCP hides unlicensed tools from `tools/list` and refuses them in
    `tools/call`.
  - The scheduler skips the SaaS sync, metric imports, IaC verification and PR
    refresh (`{"skipped":"needs a Sightline Enterprise licence"}`).
  - `POST /api/unit-metrics/<id>/sync` refuses Datadog / Metronome sources.
- **Behaviour on lapse**: ingest and actions stop; data already imported stays
  visible in the core explorer (it is the customer's data). A deployment that
  turned local login off and relies only on SSO loses SSO sign-in until the
  licence is renewed; the `SIGHTLINE_API_SECRET` break-glass still works.
- **Tests**: `npm run test:core` runs the core suites with **no licence** (all
  Enterprise features off). `npm run test:ee` runs the `ee/` suites with
  `ee/test/licensed.ts` preloaded (an in-process test hook, not reachable from
  env or HTTP). `npm test` runs both.

## 3. Code layout and the plugin seam

- `ee/lib/<module>` holds the paid code; import it as `@ee/...` (tsconfig
  path). `ee/` may import core freely.
- **Core never imports `ee/`.** It defines a contract and no-op defaults, and
  the Enterprise edition registers its implementations from one entry point:
  - `src/lib/plugins/contract.ts`: the `EePlugin` interface (route handlers by
    key, MCP tools, the AI cost source for the explorer, the IaC savings
    overlay on scans, the scheduler's SaaS sync / IaC verify / PR refresh
    jobs, gross margin for exports, business-metric imports).
  - `src/lib/plugins/ui-contract.ts`: named client UI slots (Ask, IaC, LLM
    usage pages, gross margin and metric-connection panels, SaaS connector
    sections) with plain wire-type props.
  - `ee/entry/plugin.ts` and `ee/entry/ui.tsx` implement them. Core reaches them
    only through `loadEe()` (`src/lib/plugins/ee.ts`) and `<EeSlot>`
    (`src/app/_components/plugins/EeSlot.tsx`), which import `@ee-entry/plugin`
    and `@ee-entry/ui`.
  - tsconfig `paths` maps `@ee-entry/*` to `./ee/entry/*` first and to
    `./src/lib/plugins/no-ee/*` (null plugin, empty UI registry) when `ee/` is
    absent. tsc, tsx and Next/Turbopack all honour the fallback.
- **Enterprise routes**: the handlers live in `ee/routes/<path>/route.ts`
  (`ee/routes/index.ts` lists them). Next needs a file under `src/app`, so each
  path keeps a stub there that delegates with `eeRoute(key, method)`. Without
  `ee/` the stub answers 404 `Not available`; the proxy's licence gate (402 or a
  redirect to `/pricing`) runs before it either way. Enterprise pages are
  `<EeSlot name=…>` stubs that show an "Enterprise feature" notice without
  `ee/`.
- **Without `ee/`**: MCP lists only core tools (an Enterprise tool name gets
  the licence error, or "not included in this build"), scheduled ee jobs
  report `skipped`, Datadog / Metronome metric sync and dashboard gross-margin
  sections explain that the feature is Enterprise.
- **Enforcement**:
  - ESLint `no-restricted-imports` (`eslint.config.mjs`) rejects `@ee/*` and
    relative `../ee/` imports outside `ee/`, and `@ee-entry/*` outside the two
    seam files.
  - `scripts/check-ee-boundary.ts` (`npm run check:boundary`, also a unit test)
    resolves every import specifier in core files and fails on any that points
    into `ee/` or on a plugin alias outside the seam files.
  - `npm run check:oss` (`scripts/check-oss.ts`) copies the working tree
    without `ee/` to a temp directory and runs the boundary check, a check that
    the plugin resolves to the null stub, `tsc`, ESLint, `next build` and
    `test:core` there.
  - `ee/lib/public-api/__tests__/plugin.test.ts` checks every route stub has an
    ee handler with the same methods and route config, and every ee MCP tool is
    licence-gated and keeps its place in `tools/list`.
- **Tests**: core suites (`test:core`) pass both with and without `ee/` (a few
  assert the edition they run in). Enterprise tests, including the parts split
  out of core suites (OIDC flow, IaC wiring of the storage checks, IaC audit on
  real Postgres, dual-key reads by LLM usage sources, the IaC changes API) and
  the Enterprise Floci suite, live under `ee/`. `scripts/floci/run.sh` runs the
  core Floci suite unlicensed and the `ee/` suite (licensed) only when `ee/`
  exists.
