# Sightline Community — AI FinOps agent

Find **real monthly savings** in AWS (idle resources, waste) with Cost Explorer economics, while keeping read-only **security posture** checks — across **every region** of an account, or **every account of an AWS Organization**.

**Accuracy first. Read-only scans only. Least privilege.**

> **Documentation:** [User Guide](docs/user-guide.md) · [Developer Guide](docs/developer-guide.md) · [API reference](docs/api-reference.md) · [Configuration](docs/configuration.md). Published publicly in your deployment at `/docs`.

Local integration testing: [AWS Emulator compatibility and Bedrock billing limits](docs/aws-emulator.md) (`npm run test:aws-emulator`) and the [Floci end-to-end suite](docs/testing/floci.md) (`npm run test:floci`).

## Editions and licence

This repository is **Sightline Community**: the open-source core, licensed under [AGPL-3.0-only](LICENSE). It is the complete AWS product: read-only scans and savings, Cost Explorer / CUR explorer, reports, dashboards, budgets, anomaly alerts, commitments, network flow cost, Kubernetes, virtual tags, showback, unit costs, FOCUS CSV providers, Bedrock AI spend, the filter language, the public API, the MCP server, the Terraform provider and the plan-cost GitHub Action. It runs in your own AWS account and needs no licence key.

**Sightline Enterprise** adds single sign-on (OIDC, SAML), Ask Sightline, the IaC agent that opens review-only pull requests, AI vendor spend beyond Bedrock, native SaaS cost connectors, gross margin and Jira. It is available as a hosted service or a self-hosted licence through [SignalCost](https://signalcost.com). Its code is not in this repository: this build leaves Enterprise pages out of the navigation, and Enterprise APIs answer `404 Not available`.

How the two editions fit together: [docs/design/open-core.md](docs/design/open-core.md).

## Contributing

Issues and pull requests are welcome on [civilisedcoder/sightline-oss](https://github.com/civilisedcoder/sightline-oss). Read [CONTRIBUTING.md](CONTRIBUTING.md) first: every commit needs a DCO sign-off (`git commit -s`). Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). This project follows the [Code of Conduct](CODE_OF_CONDUCT.md); the Sightline name and logo are covered by [TRADEMARK.md](TRADEMARK.md).

## Modes (product)

1. **SaaS** — customer creates a read-only IAM role that trusts Sightline’s scanner principal with an `sts:ExternalId` condition. Sightline calls `sts:AssumeRole`, then runs checks with temporary credentials.
2. **In-account** — customer deploys Sightline’s scanner role (CloudFormation / Terraform). Scans use that local role (`credentialMode=in-account` / `local`).

> **Operators:** deploy, upgrade, backup/restore, key rotation and incident response are in [docs/operations/runbook.md](docs/operations/runbook.md).

> **Pricing:** Sightline Community is free (self-hosted, no tracked-spend cap). For the hosted service or an Enterprise licence, see [SignalCost](https://signalcost.com).

## Platform modules

Sightline is a multi-module FinOps platform. The module switcher (Home · AWS · LLM) opens each module's own route space, sidebar nav, overview and settings:

| Route | What |
|---|---|
| `/app` | Platform home: savings across all modules ranked by monthly value, plus module cards (active and coming soon) |
| `/aws`, `/aws/opportunities`, `/aws/findings`, `/aws/scans`, `/aws/accounts`, `/aws/connect`, `/aws/settings` | AWS cost, security and reliability scans |
| `/llm`, `/llm/settings` | Bedrock AI spend and the AI explainer key |

Modules are registered in `src/lib/modules/registry.ts` (id, name, icon, base path, nav, config schema, opportunity sources, status). Adding a module means registering it and adding pages under `src/app/(app)/<id>/`. Kubernetes is active via OpenCost. Other providers' bills can be imported as FOCUS CSV. Old routes (`/opportunities`, `/findings`, `/scans`, `/accounts`, `/connect`, `/ai-spend`, `/settings`) permanently redirect (308) to their new homes (`src/lib/modules/redirects.ts`). App pages and APIs stay behind the auth gate (public marketing/docs/demo/share and separately token-authenticated APIs are exceptions); `/demo` has the same module switcher on sample data.

## Guided setup (one guide per module)

Each module has its own standalone guide, so you can use one without enabling the other. `/setup` is a picker (or goes straight to the guide when only one module is enabled); Home shows only enabled modules plus "Set up" cards for the rest.

- **AWS (`/aws/setup`)**: deployment mode → External ID + CloudFormation/Terraform read-only role ([template](deploy/customer-role/sightline-read-only-role.yaml)) → role ARN → regions and scope (account, or organisation with member role, OU and include/exclude filters) → per-permission test with Cost Explorer check → first AWS-only scan.
- **LLM (`/llm/setup`)**: spend source (Amazon Bedrock today; external provider usage sources are also available under `/llm/providers`) → a **dedicated** read-only Bedrock + CloudWatch + Cost Explorer role with its own External ID ([template](deploy/llm-bedrock-role/sightline-bedrock-read-only-role.yaml)), or reuse the AWS module's role if that module is already connected → attribution tags → budget/forecast preferences and optional explainer key → first LLM-only scan. The AWS module is never required.

Progress is stored per module (`setup_state` keyed by tenant + module; `.data/setup-<module>.json` in file mode). External IDs are SecretBox-sealed and shown in full once, then masked to the last 4 characters. Scans are module-scoped: `POST /api/scan {"module":"aws"|"llm"}` (AWS scans skip AI spend; LLM scans run no AWS checks) and `GET /api/scan/latest?module=`. Every setup page and API (`/api/setup`, `/api/setup/{aws|llm}[/external-id|/test|/scan]`) is behind the login gate. Optional: `SIGHTLINE_CFN_TEMPLATE_URL` / `SIGHTLINE_LLM_CFN_TEMPLATE_URL` (https) enable one-click CloudFormation quick-create links.

## Scope (current)

- Typed **Finding** model (security) + first-class **CostOpportunity** model (FinOps)
- **Multi-region scans**: one account × a list of regions, bounded concurrency, per-region status in a **ScanRun** record
- **AWS Organizations scans**: org discovery (`ListAccounts`, ACTIVE only, include / exclude / OU filters), chained AssumeRole per member account, per-account and per-account-per-region status, failing accounts isolated
- Runner returns `findings`, `opportunities`, `costSummary` (with per-region and per-account breakdown) and `scanRun`
- Credential modes: `local` | `saas-assume-role` | `in-account`
- Security checks: IAM Access Analyzer (regional), S3 Public Access Block (global), IAM root MFA & unused keys (global)
- Cost checks (also emit **CostOpportunity**): unattached EBS (+ old snapshots), unused EIPs, idle NAT, idle ALB — all regional
- Idle NAT / ALB metrics fetched with **batched CloudWatch `GetMetricData`** (up to 500 queries per call)
- **Cost Explorer** billing layer (once per scan) with fixture estimates when CE is denied / unavailable
- Money-first UI at **`/aws/opportunities`** (USD default; `SIGHTLINE_CURRENCY=USD|GBP`) with region / account columns + filters
- Auth gate via `SIGHTLINE_API_SECRET`; findings export; multi-region fixture fallback; in-account CFN/TF
- **Pluggable AI layer** (bring your own key): AWS Bedrock, OpenAI (or any OpenAI-compatible URL) and OpenRouter explain opportunities in plain English — off by default; the AI never calculates or changes savings figures

## Multi-region scanning

A scan targets **one account** and **a list of regions**.

| Check / service | Scope | Runs |
|-----------------|-------|------|
| EBS volumes & snapshots, Elastic IPs, NAT gateways, ALBs, IAM Access Analyzer | regional | once per scanned region |
| IAM (root MFA, access keys), S3 bucket listing / Public Access Block | global | once per scan (home region) |
| Cost Explorer (spend + RESOURCE_ID attribution) | global | once per scan |

### Choosing regions

Precedence (first match wins):

1. Request body **`regions`** — array (`["eu-west-1","us-east-1"]`), comma list (`"eu-west-1,us-east-1"`) or `"all"`
2. Legacy request **`region`** (single region; also used as home region)
3. **`SIGHTLINE_REGIONS`** env — e.g. `SIGHTLINE_REGIONS=eu-west-1,us-east-1` (or `all`)
4. **Discovery** via `ec2:DescribeRegions` (`AllRegions=false`, so only regions enabled / opted in for the account)
5. If discovery fails (e.g. `ec2:DescribeRegions` denied): the **home region** only, with `scanRun.regionWarning` explaining why

Invalid region names are rejected with HTTP 400 (no silent coverage loss). The **home region** (STS, discovery, global checks) is the request `region`, else the SaaS connection’s region, else `AWS_REGION` / `AWS_DEFAULT_REGION`, else `us-east-1`.

Regions are scanned with bounded concurrency: `SIGHTLINE_REGION_CONCURRENCY` (default 4, max 10) or request `concurrency`.

### Failure isolation

One region failing never fails the scan. Each region gets a status:

- `succeeded` — every regional check ran
- `partial` — some checks threw (each recorded as an info finding `check-error-<checkId>-<region>`)
- `failed` — every regional check threw (e.g. region disabled or blocked by an SCP); recorded as a single info finding `region-error-<region>`

The run status is `succeeded`, `partial` (any region/global issue) or `failed` (all regions and global checks failed). Permission gaps still fail closed as `perm-<checkId>-<region>` findings.

### ScanRun

Every scan returns (and stores) a `ScanRun`:

```ts
interface ScanRun {
  id: string
  startedAt: string; finishedAt?: string
  status: "running" | "succeeded" | "partial" | "failed"
  mode: "live" | "fixture"; credentialMode: CredentialMode
  accountId: string; accountLabel?: string; connectionId?: string
  homeRegion: string
  regions: string[]
  regionSource: "request" | "env" | "discovered" | "home-region-fallback" | "fixture"
  regionWarning?: string
  concurrency: number
  checkIds: string[]
  regionStatuses: { accountId?; region; status; startedAt; finishedAt; durationMs; checksRun; checksFailed;
                    findingCount; opportunityCount; potentialMonthlySaving; errors: { checkId; message }[] }[]
  global: { status; checksRun; checksFailed; findingCount; errors }
  counts: { findings; opportunities; regionsSucceeded; regionsPartial; regionsFailed;
            accountsSucceeded?; accountsPartial?; accountsFailed? }
  // Multi-account (also set for single-account scans with one entry)
  scope?: "account" | "organization"
  accounts?: { accountId; accountName?; status; roleArn?; startedAt; finishedAt; durationMs;
               regions; regionSource?; regionWarning?; regionStatuses; global;
               counts: { findings; opportunities; regionsSucceeded; regionsPartial; regionsFailed };
               potentialMonthlySaving; monthlySpend?; errors }[]
  accountConcurrency?: number
  organization?: { organizationId?; managementAccountId?; memberRoleName; accountSource;
                   discoveredAccounts; selectedAccounts; includeAccounts?; excludeAccounts?; ouIds?;
                   warning?; billingSource? }
}
```

Every scan is persisted by the **ScanStore** (see [Persistence](#persistence)): run metadata in `.data/scan-runs.json` (last 50, same format as before) and the full result in `.data/scans/<runId>.json`, or Postgres when `DATABASE_URL` is set. `GET /api/scan/runs` lists runs (`?id=` for one, `?limit=`); `GET /api/scan/latest` returns the latest stored result. Set `SIGHTLINE_SCAN_RUN_STORE=memory` to skip the files.

### Region in results

- Every `Finding` and `CostOpportunity` carries `region` (IAM findings use `"global"`; S3 findings use the bucket’s region).
- `costSummary` totals aggregate **across all scanned regions**; `costSummary.byRegion` breaks potential / high-confidence savings down per region. `monthlySpend` is account-wide from Cost Explorer.
- `/aws/opportunities` and `/aws/findings` show the region and offer a region filter; the regions input on both pages scans an explicit list.
- `ScanResult.region` is kept for backwards compatibility (home region); use `ScanResult.regions`.

## AWS Organizations (multi-account)

One scan can cover many member accounts, each across its regions — one `ScanRun`
with `accounts[]` (per-account status) and `regionStatuses[]` per account × region.
Full guide: [`docs/organizations.md`](docs/organizations.md).

- **Connection**: on `/aws/connect`, choose *AWS Organization* — the role ARN is the
  management (payer) or delegated-admin role, plus a **member role name**
  (default `SightlineReadOnly`) assumed in each account with the **same External ID**.
  Optional include / exclude account lists and OU ids. Single-account
  connections are unchanged (stored records without `kind` are single-account).
- **Discovery**: `organizations:ListAccounts` (paginated), `ACTIVE` accounts
  only; `ouIds` narrows to accounts under those OUs (nested). A request
  `accounts` list scans exactly those ids (non-members are reported as failed).
- **Per account**: chained `sts:AssumeRole` into `arn:aws:iam::<acct>:role/<memberRoleName>`
  (1-hour session), then the multi-region runner; global checks run once per account.
  Accounts in parallel: `SIGHTLINE_ACCOUNT_CONCURRENCY` (default 3, max 10);
  total regions in flight stay ≤ 12.
- **Failure isolation**: an account that cannot be assumed never fails the scan —
  it is `failed` in `scanRun.accounts[]` and produces an `account-error-<acct>` info finding.
- **Cost Explorer**: one payer-level `GetCostAndUsage` grouped by `LINKED_ACCOUNT`;
  if that is unavailable (denied, or not the payer), per-account CE queries with
  the member sessions. No invented savings or spend.
- **Results**: every `Finding` / `CostOpportunity` carries `accountId` + `accountName`;
  `costSummary.byAccount`; `/aws/opportunities` and `/aws/findings` have an account column
  and filter; CSV exports include the account.
- **IAM**: `docs/org-account-policy.json` (org role), member role template
  `deploy/in-account/cloudformation/sightline-member-role.yaml` (StackSet friendly) /
  `deploy/in-account/terraform/member-role/`, trust `docs/org-member-trust-policy.json`.

```bash
# Fixture org: 3 member accounts (one failing AssumeRole) × eu-west-1, us-east-1
curl -s -X POST http://localhost:3000/api/scan \
  -H "Authorization: Bearer $SIGHTLINE_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"scope":"organization","forceFixtures":true}'

# Live org scan via the saved org connection, two accounts only
curl -s -X POST http://localhost:3000/api/scan \
  -H "Authorization: Bearer $SIGHTLINE_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"scope":"organization","accounts":["111111111111","222222222222"],"regions":"eu-west-1,us-east-1"}'
```

## AI layer (pluggable LLM, bring your own key)

**The AI explains; deterministic code calculates.** Every figure comes from the CostOpportunity economics (Cost Explorer / unit estimates). The model only writes the plain-English explanation, and any currency figure it states that is not one of the deterministic values is removed and flagged.

Provider `none` is the default: the app works fully without any LLM, the Explain button is hidden and `POST /api/opportunities/:id/explain` returns `409`.

### Providers

| `SIGHTLINE_LLM_PROVIDER` | Transport | Auth | Model |
|---|---|---|---|
| `none` (default) | — | — | — |
| `bedrock` | Bedrock **Converse** API (`@aws-sdk/client-bedrock-runtime`) | AWS credential chain of the Sightline host (in-account role / task role / env). Never a stored key, never a customer's scan role | `SIGHTLINE_LLM_MODEL` required (model or inference profile id); region `SIGHTLINE_LLM_REGION` → `AWS_REGION` |
| `openai` | `fetch` → `{base}/chat/completions` | `SIGHTLINE_LLM_API_KEY` (optional for `http://localhost` e.g. Ollama) | default `gpt-4o-mini`; `SIGHTLINE_LLM_BASE_URL` for any OpenAI-compatible endpoint (Azure OpenAI proxy, Ollama, vLLM, LiteLLM) |
| `openrouter` | `fetch` → `https://openrouter.ai/api/v1/chat/completions` | `SIGHTLINE_LLM_API_KEY` | default `openai/gpt-4o-mini`; optional `HTTP-Referer` / `X-Title` via `SIGHTLINE_LLM_HTTP_REFERER` / `SIGHTLINE_LLM_APP_TITLE` |

All providers implement one interface (`src/lib/llm/types.ts`):

```ts
interface LlmProvider {
  id: string; model: string;
  complete(req: { system?, messages, maxTokens?, temperature?, responseFormat?: "text" | "json" })
    : Promise<{ text, usage: { inputTokens?, outputTokens?, totalTokens? }, model, provider }>;
}
```

Add another provider (Anthropic direct, Azure OpenAI, …) with `registerLlmProvider(info, factory)` in `src/lib/llm/registry.ts`. Requests have a timeout (`SIGHTLINE_LLM_TIMEOUT_MS`, default 30000), retries with exponential backoff + jitter on 429 / 5xx / timeouts / network errors (`SIGHTLINE_LLM_MAX_RETRIES`, default 2, honours `Retry-After`), and typed `LlmError` codes (`auth`, `rate_limit`, `timeout`, `bad_request`, `not_found`, `server`, `network`, `invalid_response`, `config`, `disabled`).

### Config

Env (`SIGHTLINE_LLM_PROVIDER`, `SIGHTLINE_LLM_MODEL`, `SIGHTLINE_LLM_API_KEY`, `SIGHTLINE_LLM_BASE_URL`, `SIGHTLINE_LLM_REGION`), or the **`/llm/settings`** page / `GET`+`PUT /api/llm-config` (behind `SIGHTLINE_API_SECRET`). Saved settings go to `.data/llm-config.json` (gitignored, file mode `0600`) and override env per field; env model / key / base URL are only inherited when the saved provider matches the env provider. The API key is **never returned** (only `apiKeySet` + `apiKeyMasked`, e.g. `****abcd`) and **never logged**; omit `apiKey` on `PUT` to keep the saved key, `clearApiKey: true` removes it. Base URLs must be `https` (plain `http` only for localhost) and may not embed credentials. `SIGHTLINE_LLM_STORE=memory` keeps settings and the explanation cache in memory.

```bash
# OpenRouter
export SIGHTLINE_LLM_PROVIDER=openrouter SIGHTLINE_LLM_API_KEY=sk-or-... SIGHTLINE_LLM_MODEL=anthropic/claude-3.5-haiku
# Bedrock (in-account; role needs bedrock:InvokeModel on the model)
export SIGHTLINE_LLM_PROVIDER=bedrock SIGHTLINE_LLM_MODEL=anthropic.claude-3-haiku-20240307-v1:0 SIGHTLINE_LLM_REGION=eu-west-1
# Ollama (OpenAI-compatible, no key)
export SIGHTLINE_LLM_PROVIDER=openai SIGHTLINE_LLM_BASE_URL=http://localhost:11434/v1 SIGHTLINE_LLM_MODEL=llama3.1

curl -s -X POST http://localhost:3000/api/opportunities/<id>/explain \
  -H "Authorization: Bearer $SIGHTLINE_API_SECRET"
```

### Explainer

`POST /api/opportunities/:id/explain` (or **Explain** on `/aws/opportunities`) uses the server's copy of the opportunity from the latest scan (or a validated `opportunity` in the body whose id matches), asks for JSON `{summary, whyWaste, risks[], verificationSteps[], nextAction}`, validates it, then runs the **figure post-check**: every `£` / `$` / `€` / `GBP` / `USD` / `EUR` amount must equal the opportunity's current monthly cost, monthly saving or annual saving (to the penny, or that value as a whole number) in the opportunity's currency. Anything else is replaced with `[figure removed]` and listed in `figureCheck.removed`. The response's `deterministic` block carries the numbers the UI shows. Explanations are cached per opportunity id + provider/model + a fingerprint of the facts sent (`.data/llm-explanations.json`, last 500); `{"force": true}` regenerates.

### Data sent to the model (only when Explain is clicked)

| Sent | Never sent |
|---|---|
| Resource type and short id (e.g. `vol-…`; ARN-shaped ids reduced to the last segment) | Account ids, account names |
| Region, category, confidence, risk, effort, lookback days | Any ARN (resource or role), ExternalIds |
| Deterministic economics: current monthly cost, monthly / annual saving, saving %, currency | Tags, owners, emails |
| Recommendation summary / reasoning / implementation text | Raw evidence payloads, evidence links |
| Evidence summaries (max 5, ≤ 600 chars each) | AWS credentials, API keys, `SIGHTLINE_API_SECRET` |

All sent text is scrubbed (ARNs, 12-digit account ids, AWS access key ids, `sk-…` keys, ExternalId mentions, emails and long token-like strings are redacted). With `bedrock` the data stays in your AWS account's Bedrock region; with `openai` / `openrouter` it goes to that provider under your own key and their data policy. Prompts, model output and keys are never logged.

### IAM (optional, off by default)

Only for `bedrock`: `bedrock:InvokeModel` (this also authorises the Converse API) on the configured model. In-account templates: `BedrockModelId` (CFN) / `bedrock_model_id` (TF), plus `BedrockExtraModelArns` / `bedrock_extra_model_arns` for the foundation models behind a cross-region inference profile. Empty by default = no Bedrock permission. Scanning permissions are unchanged and remain read-only; the SaaS customer role never gets Bedrock access (in SaaS mode Bedrock runs with Sightline's own credentials).

## AI Spend (Bedrock first)

All AI spend in one place, attributed to an owner, reconciled to the bill, with deterministic what-ifs. Page: `/llm` (also in `/demo` on sample data). Computed on **Run scan**; `GET /api/ai-spend` reads the stored latest run, `POST /api/ai-spend/scenarios` runs what-ifs.

**Collectors (read-only, `src/lib/ai-spend/sources/bedrock`)** — separate from analysis:

| Source | Calls | Gives |
| --- | --- | --- |
| Cost Explorer (once per scan; payer in org scope) | `ce:GetDimensionValues` (finds `"… (Amazon Bedrock Edition)"` marketplace lines), `ce:GetCostAndUsage` DAILY by `USAGE_TYPE`×`REGION`, by each attribution tag, and by `LINKED_ACCOUNT` (org) | Billed spend — the source of truth |
| CloudWatch `AWS/Bedrock` (per account × region) | `cloudwatch:ListMetrics` (ModelId discovery) + batched `cloudwatch:GetMetricData` | Invocations, InputTokenCount, OutputTokenCount per ModelId |
| Bedrock control plane (per account × region) | `bedrock:ListFoundationModels`, `bedrock:ListInferenceProfiles` (APPLICATION), `bedrock:ListTagsForResource` | Model names; application inference profile tags → attribution |
| Bedrock model invocation logs (opt-in, per account × region) | `bedrock:GetModelInvocationLoggingConfiguration`, `s3:ListBucket` + `s3:GetObject` on `AWSLogs/<account>/BedrockModelInvocationLogs/*` of the log bucket only, one extra `ce:GetCostAndUsage` (SERVICE × USAGE_TYPE), `cloudwatch:GetMetricData` for coverage | Billed Bedrock cost split per request by `requestMetadata` keys and IAM principal ([docs/bedrock-invocation-logs.md](docs/bedrock-invocation-logs.md)) |

Never `InvokeModel`. Access denied → an info finding naming the missing action; the scan never fails. `SIGHTLINE_AI_SOURCES=off` disables the module.

**Model.** `AiSpendRecord` (source, view, provider, model, region, accountId, period, tokens, invocations, billed `cost`, list-price `estimatedCost`, attribution `{app,team,customer,developer}` or `"unattributed"`, `dedupeKey`). Records carry a *view* (`usage` / `attribution` / `account`) so re-groupings never double count. `AiSpendSummary`: total + 30-day run rate, by model (billed and estimated side by side), by attribution tag (unattributed always shown), by region / account, daily trend, **reconciliation** (billed vs token×list price, gap, unpriced tokens) and a labelled **projection**.

**Price table.** `src/lib/ai-spend/pricing/bedrock.json` — versioned AWS **list** prices (USD/1M tokens, Standard tier) with source URL and effective date per entry, copied from the public Bedrock pricing page. The base table is augmented with verified AWS Price List Claude, Nova and Llama rows from `src/lib/llm-prices`. Models absent from the combined verified table get **no estimate** (billed cost still shows). Matching is by `ListFoundationModels` display name.

**Scenarios (pure, `scenarios.ts`).** Model swap, routing x% to a cheaper model, prompt caching (only where a cached-input price is published), batch (only where a batch discount is documented). Each returns monthly/annual delta, assumptions, confidence and risk. Forecast = least-squares trend over the last N days + optional growth rate, always labelled a projection.

**Opportunities.** A swap is emitted as a `CostOpportunity` (category `ai-spend`) only when both models are in the price table and the target is a cheaper tier of the same family; the saving % from list prices is applied to the **billed** model cost when CE lines match (so GBP accounts stay correct). Quality risk is flagged; Explain works as for any opportunity (the LLM explains, never calculates).

**Config.** `SIGHTLINE_AI_ATTRIBUTION_TAGS=app,team,customer` (must be activated as cost allocation tags), `SIGHTLINE_AI_LOOKBACK_DAYS` (7–90, default 30). Per-request attribution from Bedrock model invocation logs: `SIGHTLINE_BEDROCK_INVOCATION_LOGS=auto` (or `us-east-1=s3://bucket/prefix,...`), optional `SIGHTLINE_BEDROCK_LOG_METADATA_KEYS=team,feature` — off by default, see [docs/bedrock-invocation-logs.md](docs/bedrock-invocation-logs.md).

Other AI vendors (provider usage APIs, Kong and Cloudflare AI Gateway, OpenTelemetry ingest), cross-source reconciliation and vendor AI spend in cost views are available in Sightline Enterprise.

## CostOpportunity model

```ts
interface CostOpportunity {
  id: string
  resource: { arn?: string; id: string; type: string; accountId: string; accountName?: string; region: string; tags: Record<string, string>; owner?: string }
  economics: { currentMonthlyCost: number; estimatedMonthlySaving: number; estimatedAnnualSaving: number; savingPercent: number; currency: string }
  analysis: { category: "idle" | "rightsize" | "architecture" | "commitment" | "storage"; confidence: number; risk: "very-low" | "low" | "medium" | "high"; effort: "minutes" | "hours" | "days" | "project"; lookbackDays: number }
  evidence: Evidence[]
  recommendation: { summary: string; reasoning: string; implementation?: string }
  verification?: { implementedAt?: string; predictedMonthlySaving?: number; realisedMonthlySaving?: number }
  checkId: string
  status: "open" | "resolved" | "suppressed"
}
```

`ScanResult.costSummary`: `{ currency, monthlySpend?, potentialMonthlySaving, highConfidenceMonthlySaving, byRegion: { region, opportunityCount, potentialMonthlySaving, highConfidenceMonthlySaving }[], byAccount: { accountId, accountName?, opportunityCount, potentialMonthlySaving, highConfidenceMonthlySaving, monthlySpend? }[] }` (high-confidence = confidence ≥ 0.75). Ranked by `estimatedMonthlySaving` descending.

## Billing backbone: CUR 2.0 via Athena (in-account)

The AWS module's **Cost explorer** (`/aws/costs`) shows daily cost grouped by service, account, region, usage type, resource ID or tag, with filters, a date range, a stacked chart, a breakdown table and CSV export (`GET /api/aws/costs?...&format=csv`).

Data source, in order:

1. **CUR 2.0** (recommended). Deploy `deploy/in-account/cur` (CloudFormation `sightline-cur.yaml` or the Terraform module) in the payer account, `us-east-1`. It creates an AWS Data Exports CUR 2.0 export (daily, resource IDs, Parquet) into an S3 bucket you own, a Glue crawler/table and an Athena workgroup with a 10 GB per-query scan guardrail. It also attaches a **read-only** query policy to the Sightline role (Athena query actions on that workgroup only, Glue read on that database, S3 read on the export prefix; the only write is Athena query results into the workgroup's results prefix). Point Sightline at it in the AWS setup guide (paste the outputs → **Test CUR query**) or with `SIGHTLINE_CUR_DATABASE`, `SIGHTLINE_CUR_TABLE` (default `cur_data`), `SIGHTLINE_CUR_WORKGROUP`, `SIGHTLINE_CUR_REGION`.
2. **Cost Explorer** fallback (`ce:GetCostAndUsage`, daily, grouped). Resource-ID grouping needs CUR.
3. **Demo** (`demo=1`): fixture CUR rows only, clearly labelled.

Queries are built from a closed allow-list of dimensions/columns; every user value (dates, filter values, tag key) is a bound Athena `ExecutionParameter`. Billing-period partitions are pruned. Numbers are computed deterministically; the AI layer never produces cost figures. See `deploy/in-account/cur/README.md`.

## Anomalies, budgets and commitments (AWS module)

All three are read-only and computed deterministically; the AI layer only explains.

- **Anomalies** (`/aws/anomalies`, `GET /api/aws/anomalies?groupBy=service|account|region|usage_type|tag&tagKey=&z=3&pct=30&minImpact=5&baselineDays=14&days=14`). For each group, each recent day is compared with the mean of the previous `baselineDays` days. It is flagged only if the z-score (sample standard deviation) is at least `z`, the increase is at least `pct`% and the excess is at least `minImpact` per day. The top five anomalies get drivers from a second query one level down (service → usage type, usage type → resource ID with CUR or account without it, and anything else → service). AWS Cost Anomaly Detection results (`ce:GetAnomalies`) appear alongside; if you have no monitor, that panel is empty. AWS monitors are free to create.
- **Budgets** (`/aws/budgets`, `GET|POST|DELETE /api/aws/budgets`). These are monthly Sightline budgets for the whole bill, a module (`llm` = Bedrock, `aws` = everything else), or services, accounts, regions or tag values. The forecast is month-to-date actual plus the average of the last 7 complete days for the rest of the month (today is topped up to that rate). Status is `ok`, `warn` (alert %), `forecast-over` or `over`. Budgets are stored with the AWS module's setup state (file or Postgres); nothing is created in AWS. Existing AWS Budgets are listed read-only (`budgets:ViewBudget`).
- **Commitments** (`/aws/commitments`, `GET /api/aws/commitments?term=ONE_YEAR|THREE_YEARS&payment=NO_UPFRONT|PARTIAL_UPFRONT|ALL_UPFRONT`). This shows Savings Plans and RI coverage and utilisation, plus purchase recommendations for Compute and EC2 Instance Savings Plans and EC2/RDS/ElastiCache/OpenSearch/Redshift RIs. Each recommendation is a `CostOpportunity` with `analysis.category = "commitment"` and a `commitment` block (term, payment, upfront, recurring, break-even months = U / (U/T + S)). Live AWS scans add the 1-year, no-upfront recommendations to their opportunities (opt out with `SIGHTLINE_COMMITMENTS=off`). **Sightline never purchases commitments**, and the role has no purchase permissions.
- **Cost of the calls:** Cost Explorer API requests cost about $0.01 each. A commitments refresh makes about 11 calls and is cached in-process for 6 hours. An anomaly run makes up to 6 cost queries (Athena when CUR is configured) plus 1 `GetAnomalies` call. Every page has a **Demo data** toggle that makes no AWS calls.
- **IAM additions** (all templates): `ce:GetAnomalies`, `ce:GetAnomalyMonitors`, `ce:GetSavingsPlansPurchaseRecommendation`, `ce:GetReservationPurchaseRecommendation`, `ce:GetSavingsPlansCoverage`, `ce:GetSavingsPlansUtilization`, `ce:GetReservationCoverage`, `ce:GetReservationUtilization` and `budgets:ViewBudget`. Re-deploy or update the role stack to pick them up. Without them, the pages degrade to a notice.

## Cost Explorer setup

Grant `ce:GetCostAndUsage` and `ce:GetCostAndUsageWithResources` (already in `docs/saas-customer-permissions.json`, CFN, Terraform). Enable Cost Explorer in the account. Optional:

```bash
export SIGHTLINE_CURRENCY=USD   # default ($); or GBP (£)
```

When CE is unavailable, Sightline uses fixture unit estimates so `/aws/opportunities` stays demoable (`billingWarning` may be set).

### Demo: fixture vs live

| Mode | How | What you see |
|------|-----|--------------|
| **Fixture** | No AWS creds / failed AssumeRole / `forceFixtures` | Multi-region demo across **eu-west-1, us-east-1, eu-central-1**: ~$52.85 in eu-west-1 (250 GiB EBS, idle NAT), ~$63.43 in us-east-1 (EBS, snapshot, EIP, NAT, ALB), ~$23.28 in eu-central-1 (EIP, ALB, 40 GiB EBS) + sample monthly spend. Unit costs are us-east-1 USD list prices (see `src/lib/billing/fixture-costs.ts`); the organisation demo on `/demo` (us-east-1 + us-west-2, $141.53/month) is regenerated with `npx tsx scripts/generate-demo-data.ts` |
| **Live** | Creds + read-only actions | Real findings per region, real CE monthly spend + RESOURCE_ID attribution where available |

```bash
export SIGHTLINE_API_SECRET=$(openssl rand -hex 32)
export SIGHTLINE_CURRENCY=GBP
npm install && npm test && npm run build && npm run start
# Login → /opportunities → Run scan (optionally type regions, e.g. eu-west-1,us-east-1)

# Fixture demo limited to two regions
curl -s -X POST http://localhost:3000/api/scan \
  -H "Authorization: Bearer $SIGHTLINE_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"forceFixtures":true,"regions":["eu-west-1","eu-central-1"]}'

# Live: explicit regions via env, or let DescribeRegions discover enabled regions
export SIGHTLINE_REGIONS=eu-west-1,us-east-1,eu-central-1
curl -s -X POST http://localhost:3000/api/scan \
  -H "Authorization: Bearer $SIGHTLINE_API_SECRET" \
  -H 'content-type: application/json' -d '{}'
```

## Cost checks (read-only)

Never delete resources or call write APIs. Missing permissions fail closed.

| Check ID | Flags | Key IAM |
|----------|-------|---------|
| `ec2.unattached-ebs-volumes` | Volumes `status=available` | `ec2:DescribeVolumes` |
| `ec2.old-ebs-snapshots` | Snapshots older than 90 days | `ec2:DescribeSnapshots` |
| `ec2.unassociated-elastic-ips` | No `AssociationId` | `ec2:DescribeAddresses` |
| `ec2.idle-nat-gateways` | Zero NAT traffic 14d | `ec2:DescribeNatGateways`, `cloudwatch:GetMetricData` |
| `elbv2.idle-application-load-balancers` | No targets / zero RequestCount 14d | ELBv2 describe + `cloudwatch:GetMetricData` |
| `rds.idle-instances` | `available`, max `DatabaseConnections` = 0 over 14d | `rds:DescribeDBInstances`, `cloudwatch:GetMetricData` |
| `rds.stopped-instances` | `stopped` (storage still billed; auto-starts after 7 days) | `rds:DescribeDBInstances` |
| `rds.old-manual-snapshots` | Manual snapshots older than 90 days | `rds:DescribeDBSnapshots` |
| `rds.previous-generation-classes` | `db.t2/m4/r4/m3/r3…` classes | `rds:DescribeDBInstances` |
| `rds.gp2-storage` | gp2 storage (move to gp3) | `rds:DescribeDBInstances` |
| `ec2.gp2-volumes` | Attached gp2 volumes cheaper on gp3 with gp2's baseline kept (iops = 3/GiB above 3,000; 250 MiB/s above 170 GiB); verified gp2/gp3 storage, IOPS and throughput prices; confidence 0.85 | `ec2:DescribeVolumes` |
| `logs.never-expire-log-groups` | Log groups with no retention; saving = stored GB × Logs storage price × share older than 30 days (1 − 30/age, steady ingestion assumed); confidence 0.75 (≥ 180 days and ≥ 1 GB) else 0.55 | `logs:DescribeLogGroups`, `logs:ListTagsForResource` (tags only, optional) |
| `rds.multi-az-non-prod` | Multi-AZ with an `Environment`/`env`/`stage` tag of dev/test/staging/… | `rds:DescribeDBInstances` |
| `ecs.zero-desired-with-load-balancer` | `desiredCount` 0 but target groups attached | `ecs:List*/Describe*` |
| `ecs.overprovisioned-services` | Peak daily CPU < 10% and memory < 20% over 14d | `ecs:*`, `cloudwatch:GetMetricData` |
| `ecs.fargate-spot-candidates` | On-demand Fargate service tagged non-prod | `ecs:DescribeServices` |
| `ecs.empty-clusters-with-instances` | EC2 container instances, no tasks/services | `ecs:DescribeClusters` |
| `eks.empty-clusters` | No nodes (node groups at 0, no Fargate profile, no tagged instances) | `eks:*` read, `ec2:DescribeInstances` |
| `eks.extended-support-versions` | Kubernetes version in extended support | `eks:DescribeClusterVersions` |
| `eks.idle-node-groups` | Peak daily ASG CPU < 5% over 14d | `eks:DescribeNodegroup`, `cloudwatch:GetMetricData` |
| `eks.previous-generation-node-groups` | Previous-generation instance types | `eks:DescribeNodegroup` |
| `ec2.idle-instances` | Running, CPU mean < 2% and max < 10%, network < ~5 MB/day over 14d. `SIGHTLINE_EC2_IDLE_LOOKBACK_HOURS` (1–335) enables a short lookback, flagged low confidence | `ec2:DescribeInstances`, `cloudwatch:GetMetricData` |
| `ec2.stopped-instances-with-ebs` | Stopped instance with attached EBS (priced per GB-month) | `ec2:DescribeInstances`, `ec2:DescribeVolumes` |
| `ec2.previous-generation-instances` | Previous-generation family; saving = price gap to the same size of the current family | `ec2:DescribeInstances` |
| `ec2.oversized-instances` | CPU mean < 10% and daily max < 40% over 14d → one size down (medium risk) | `ec2:DescribeInstances`, `cloudwatch:GetMetricData` |

RDS / ECS / EKS / EC2 savings use only the verified prices in `src/lib/billing/service-prices.ts` and `src/lib/billing/ec2-prices.ts` (EC2 On-Demand Linux hourly prices for common types, and EBS GB-month) (AWS Price List, us-east-1 and eu-west-2: EKS control plane and extended-support fee, ALB hour, RDS storage and snapshot GB-month). Anything that depends on instance-hour, Fargate or other unlisted prices is shown as **Unknown** rather than estimated, and exports as a blank cell.

### Batched CloudWatch metrics

Idle NAT and idle ALB checks collect every candidate resource in a region and fetch metrics in batched `GetMetricData` calls (≤ 500 queries per call, `NextToken` handled) via `src/lib/scan-engine/cloudwatch-batch.ts`. Thresholds and semantics are unchanged from the old per-resource `GetMetricStatistics` calls: 14-day lookback, daily (`86400`s) `Sum`, missing datapoints count as 0, resources younger than the lookback are not judged on traffic. A query CloudWatch cannot answer (`InternalError` / `Forbidden`) raises an error instead of reading as 0, so it can never create a false "idle" finding. `cloudwatch:GetMetricStatistics` is no longer required.

## Permissions

`docs/saas-customer-permissions.json`, `deploy/in-account/cloudformation/sightline-scanner.yaml` and `deploy/in-account/terraform/main.tf` grant read-only actions only, including `ec2:DescribeRegions` (region discovery) and `cloudwatch:GetMetricData` (batched idle metrics).

Organizations scans add, on the management / delegated-admin role only: `organizations:DescribeOrganization`, `ListAccounts`, `ListAccountsForParent`, `ListChildren`, and `sts:AssumeRole` on `arn:aws:iam::*:role/SightlineReadOnly` restricted to the same org (`aws:ResourceOrgID = ${aws:PrincipalOrgID}`) — see `docs/org-account-policy.json`, or `OrgMemberRoleName` / `org_member_role_name` on the in-account templates. Member accounts get the same read-only policy as single-account scans (`sightline-member-role.yaml`).

## Architecture

```
src/app/opportunities/        # Money-first FinOps table (region column + filter)
src/app/findings/             # Security posture (region badge + filter)
src/app/_components/          # ScanRun panel (+ per-account table), region / account filters, scope select
src/app/api/scan/             # POST/GET scan, /export, /runs
src/app/api/llm-config/       # GET/PUT AI provider settings (key masked)
src/app/api/opportunities/[id]/explain/  # AI explanation of one opportunity
src/app/settings/             # AI layer settings page
src/lib/llm/                  # pluggable LLM layer
  types.ts, registry.ts       # LlmProvider interface, provider registry / factory
  providers/                  # bedrock (Converse), openai (+ compatible base URL), openrouter
  config.ts, retry.ts         # env + .data/llm-config.json, timeouts / backoff, typed errors
  explain/                    # payload (data minimisation), schema, figure post-check, cache
src/lib/billing/              # Cost Explorer (+ payer LINKED_ACCOUNT attribution) + fixtures
src/lib/connect/              # connection store, AssumeRole / member role chaining, organizations.ts (discovery, filters)
src/lib/scan-engine/
  runner.ts                   # account × regions orchestration, ScanRun, org scan entry point
  org-runner.ts               # accounts × regions orchestration, account concurrency, failure isolation
  org-fixtures.ts             # fixture org (3 accounts, one failing AssumeRole, 2 regions)
  scan-status.ts              # region / account / run status helpers
  regions.ts                  # region parsing, SIGHTLINE_REGIONS, DescribeRegions discovery
  concurrency.ts              # bounded region concurrency
  cloudwatch-batch.ts         # GetMetricData batching helper
  scan-run-store.ts           # ScanRun reads via the ScanStore (src/lib/store)
  checks/                     # pluggable checks (scope: regional | global)
proxy.ts                      # (Next 16 "proxy", formerly middleware) Gates /connect, /findings, /opportunities, /settings
```

## Persistence

Pages load the latest **stored** scan (`GET /api/scan/latest?scope=&connectionId=`) and only call AWS when you click **Run scan** (`POST /api/scan`). The dashboard shows "Last scanned …" and an empty state with a Run scan button before the first scan. A second scan for the same scope while one is running returns **409** `{ runId, startedAt }` (in-process guard; multi-instance deployments need the async worker queue on the roadmap). Explain reads opportunities from the store, so it works after a restart.

- **File (default, no DB):** `.data/scan-runs.json` + `.data/scans/<runId>.json` (mode 0600, newest 50 kept).
- **Postgres:** set `DATABASE_URL` (optional `SIGHTLINE_DB_SSL=require`, `SIGHTLINE_TENANT_ID`, `SIGHTLINE_DB_RETAIN_RUNS`). Migrations in `db/migrations/*.sql` are applied automatically on first use (tracked in `schema_migrations`). Tables `scan_runs`, `findings`, `opportunities`, `connections`, each with `tenant_id` (default `'default'`); sensitive columns are SecretBox-encrypted (`external_id_enc`).

### Secrets at rest (SecretBox)

The saved LLM API key (`.data/llm-config.json` → `apiKeySealed`) and connection External IDs (`.data/connections.json`) are encrypted with AES-256-GCM. Key source, first match wins:

1. `SIGHTLINE_KMS_KEY_ID` (+ optional `SIGHTLINE_KMS_REGION`): KMS envelope encryption (`GenerateDataKey`/`Decrypt`, encryption context `{app: "sightline", purpose}`). The CFN parameter `SecretsKmsKeyArn` / TF variable `secrets_kms_key_arn` grants exactly those two actions on that key (off when empty).
2. `SIGHTLINE_ENCRYPTION_KEY`: base64 of 32 random bytes (`openssl rand -base64 32`).
3. Otherwise derived from `SIGHTLINE_API_SECRET` via HKDF, with a startup warning (rotating the API secret then makes stored secrets unreadable: re-enter them).

Existing plaintext values are migrated transparently: read, then re-written encrypted. Keys and External IDs are never logged or returned (masked to the last 4).

## Auth

Browser login (`POST /api/auth/login`) compares the secret in constant time and sets a **signed session cookie** (`sightline_auth`: random session id + issued/expiry, HMAC-SHA256; the cookie never contains the secret). Sessions last `SIGHTLINE_SESSION_TTL_HOURS` (default 12); the signing key derives from `SIGHTLINE_SESSION_SECRET` if set, else `SIGHTLINE_API_SECRET` (changing either logs everyone out). Cookies are `HttpOnly; SameSite=Lax`, and `Secure` when the request is https (or `x-forwarded-proto: https`) or `SIGHTLINE_COOKIE_SECURE=true`. Over plain http the cookie is sent unencrypted, so anyone on the network path can replay it: **run Sightline behind TLS** and set `SIGHTLINE_COOKIE_SECURE=true` in production. Cookies from older versions (raw secret) are rejected; just log in again. `Authorization: Bearer` / `x-sightline-secret` still work for API clients (constant-time compare).

Protects `/api/connect`, `/api/scan`, `/api/scan/export`, `/api/scan/runs`, `/api/llm-config`, `/api/opportunities/:id/explain`, `/aws/connect`, `/aws/findings`, `/aws/opportunities`, `/settings`.

```bash
export SIGHTLINE_API_SECRET=$(openssl rand -hex 32)
curl -s -X POST http://localhost:3000/api/scan \
  -H "Authorization: Bearer $SIGHTLINE_API_SECRET" \
  -H 'content-type: application/json' -d '{"regions":"eu-west-1,us-east-1"}'
```

## Access: roles and audit log

- **Roles:** `admin` (all configuration: access, notifications, connections, LLM, setup), `editor` (scans, explanations, budgets), `viewer` (read only). Every API route and method is mapped in `src/lib/auth/rbac.ts`. The middleware and every handler enforce the same table, and an unmapped route defaults to admin. A test fails if any route or method is missing from the table.
- **SSO (OIDC, SAML):** available in Sightline Enterprise.
- **Local admin fallback:** the `SIGHTLINE_API_SECRET` login form signs you in as admin. Bearer API-secret calls act as admin.
- **Audit log (Admin → Audit):** append-only and SHA-256 hash-chained, with chain verification shown on the page. It records logins, logouts, denials, configuration changes, every mutating API call, scans, cron runs, notifications (sent, failed, suppressed). In Postgres a trigger rejects UPDATE and DELETE. The file store only appends JSONL. Secret-like detail fields are redacted.
- **Per-user local accounts (Admin → Users):** email and password accounts, each with a role. Passwords are hashed with scrypt (N=2^15, salted) and must be at least 12 characters and not contain the email. Five failed logins lock that email for 15 minutes; unknown emails take the same time to reject. Admins create users with a temporary password that must be changed at first login (`/account`). Changing a role, disabling a user or resetting a password signs that user out at once (session version), and every API call re-reads the account. Admins can't demote, disable or delete themselves. These logins follow the same "local login" switch as the API secret.

### Public API and MCP server (FinOps-as-code)

Admins create API keys in **Admin → API keys**. Each key has one or more scopes (`scans:read`, `opportunities:read`, `iac:read`, `reports:read`, `reports:write`, `virtual-tags:read`, `virtual-tags:write`, `budgets:read`, `budgets:write`, `dashboards:read`, `dashboards:write`, `notifications:read`, `notifications:write`, `custom-providers:read`, `custom-providers:write`, `unit-metrics:read`, `unit-metrics:write`, `llm-usage:read`), an optional expiry (1-365 days), and can be revoked at once. A key looks like `slk_<id>_<secret>`. It is shown once; only its SHA-256 hash is stored. Keys work only on the public API and MCP server, never on the app's own API, and each key is limited to 120 requests a minute. The limit is counted in the platform store, so on Postgres (`rate_limits` table, migration 005) it is shared by every instance; the file and memory stores count per process. Creating and revoking keys, scope denials and write mutations are in the audit log.

REST (send `Authorization: Bearer slk_…`):

| Endpoint | Scope | Returns / effect |
| --- | --- | --- |
| `GET /api/v1/openapi.json` | none | OpenAPI 3.1 description of this API (no data) |
| `GET /api/v1/me` | any | the key's name, scopes, expiry |
| `GET /api/v1/scans/latest` | `scans:read` | latest scan summary |
| `GET /api/v1/opportunities?limit=&minMonthlySaving=&status=` | `opportunities:read` | opportunities, largest saving first |
| `GET /api/v1/reports` | `reports:read` | saved reports (schedule frequency only; channel IDs never returned) |
| `POST /api/v1/reports` | `reports:write` | create a saved report (201) |
| `GET /api/v1/reports/<id>` | `reports:read` | one saved report |
| `PUT /api/v1/reports/<id>` | `reports:write` | update a saved report |
| `DELETE /api/v1/reports/<id>` | `reports:write` | delete a saved report (and its annotations / dashboard widgets) |
| `GET /api/v1/virtual-tags` | `virtual-tags:read` | virtual tags and ordered rules |
| `POST /api/v1/virtual-tags` | `virtual-tags:write` | create a virtual tag (201) |
| `GET /api/v1/virtual-tags/<id>` | `virtual-tags:read` | one virtual tag |
| `PUT /api/v1/virtual-tags/<id>` | `virtual-tags:write` | update a virtual tag |
| `DELETE /api/v1/virtual-tags/<id>` | `virtual-tags:write` | delete a virtual tag (refused if an allocation policy still uses it) |
| `GET/POST /api/v1/budgets` | `budgets:read` / `budgets:write` | list/create budget config |
| `GET/PUT/DELETE /api/v1/budgets/<id>` | `budgets:read` / `budgets:write` | read/replace/delete budget config |
| `GET/POST /api/v1/dashboards` | `dashboards:read` / `dashboards:write` | list/create dashboard |
| `GET/PUT/DELETE /api/v1/dashboards/<id>` | `dashboards:read` / `dashboards:write` | read/replace/delete dashboard (delete also revokes share links) |
| `GET/POST /api/v1/notification-channels` | `notifications:read` / `notifications:write` | list/create channels (secrets write-only; never returned) |
| `GET/PUT/DELETE /api/v1/notification-channels/<id>` | `notifications:read` / `notifications:write` | get/update/delete one channel (delete refused while rules/digest reference it) |
| `GET/POST /api/v1/notification-rules` | `notifications:read` / `notifications:write` | list/create notification routing rules (event → existing channel ids) |
| `GET/PUT/DELETE /api/v1/notification-rules/<id>` | `notifications:read` / `notifications:write` | read/replace/delete a routing rule |
| `GET/POST /api/v1/custom-providers` | `custom-providers:read` / `custom-providers:write` | list/create custom (non-AWS) cost providers (max 20) |
| `GET/PUT/DELETE /api/v1/custom-providers/<id>` | `custom-providers:read` / `custom-providers:write` | get/update/delete one provider (currency locked once data is imported; delete removes its imported data) |
| `GET/POST/DELETE /api/v1/custom-providers/<id>/imports` | `custom-providers:read` / `custom-providers:write` | import history / FOCUS CSV import (`text/csv`, `?dryRun=1`, 422 with line numbers; 409 for a Datadog-synced provider) / clear one month (`?month=YYYY-MM`) |
| `GET/POST /api/v1/unit-metrics` | `unit-metrics:read` / `unit-metrics:write` | list/create unit-cost metrics (max 50) |
| `GET/PUT/DELETE /api/v1/unit-metrics/<id>` | `unit-metrics:read` / `unit-metrics:write` | get/replace/delete one metric (delete removes its daily values and dashboard widgets) |
| `GET/POST/DELETE /api/v1/unit-metrics/<id>/points` | `unit-metrics:read` / `unit-metrics:write` | read / push daily values (JSON `{ "points": [{ "date", "value" }] }` or `date,value` CSV; `?mode=merge` (default) or `?mode=replace`) / clear them |

Responses contain an explicit allowlist of fields (no evidence, validation data, report channel IDs, webhook URLs, signing secrets or SMTP passwords). Write scopes mutate reports, virtual tags, budgets, dashboards, notification channels, notification routing rules, custom providers (including their FOCUS CSV cost imports) and unit metrics (including their daily values) in Sightline only: they never call AWS (unit metric CloudWatch sync stays in the UI), never Send now or send test notifications, never create/refresh share links or export PDF, and never open IaC PRs. Channel secrets are accepted on write and never returned. Schedule `channelIds` may be set on write (same as the UI) so FinOps-as-code can wire delivery, but they are stripped from every read response. Digest / rate-limit / dedupe stay admin-UI-only.

MCP: `POST /api/mcp` speaks MCP over Streamable HTTP (JSON responses, protocol 2025-06-18, 2025-03-26 or 2024-11-05) with read tools `get_latest_scan`, `list_opportunities`, `list_iac_changes`, `list_reports`, `list_virtual_tags`, `list_budgets`, `list_dashboards`, `list_notification_channels`, `list_notification_rules`, `list_custom_providers`, `list_saas_connections`, `list_unit_metrics`, `get_unit_metric_points`, `get_llm_usage`, `get_llm_reconciliation` and write tools `create_report`, `update_report`, `delete_report`, `create_virtual_tag`, `update_virtual_tag`, `delete_virtual_tag`, `create_budget`, `update_budget`, `delete_budget`, `create_dashboard`, `update_dashboard`, `delete_dashboard`, `create_notification_channel`, `update_notification_channel`, `delete_notification_channel`, `create_notification_rule`, `update_notification_rule`, `delete_notification_rule`, `create_custom_provider`, `update_custom_provider`, `delete_custom_provider`, `import_custom_provider_csv`, `clear_custom_provider_month`, `create_unit_metric`, `update_unit_metric`, `delete_unit_metric`, `put_unit_metric_points`, `clear_unit_metric_points`, each needing the same scope as its REST endpoint; `tools/list` only shows the tools the key can call. Write tools are annotated `readOnlyHint: false` (deletes, CSV imports, month clears and unit metric point writes/clears also `destructiveHint: true`). For example, in a client's MCP config: `{ "url": "https://sightline.example.com/api/mcp", "headers": { "Authorization": "Bearer slk_…" } }`. Requests with a browser `Origin` from another host are refused. Not supported: server-sent event streams, sessions, resources and prompts. A Terraform provider for the same write surface lives in [`terraform-provider-sightline/`](terraform-provider-sightline/) (`sightline_report`, `sightline_virtual_tag`, `sightline_budget`, `sightline_dashboard`, `sightline_notification_channel`, `sightline_notification_rule`, `sightline_custom_provider`, `sightline_unit_metric`, plus the channel lookup data source; build locally — see [docs/terraform-provider.md](docs/terraform-provider.md)). Channel secrets are write-only; custom provider cost data is loaded via the imports endpoint and unit metric daily values via the points endpoint, not Terraform.

### Two-factor authentication (local accounts)

Local accounts can turn on TOTP two-factor authentication under **Your account → Two-factor authentication**. Any authenticator app works (30-second, 6-digit, SHA-1 codes).

- **At enrolment:** you get 10 single-use recovery codes, shown once.
- **Sign-in:** after the password, Sightline asks for a code. The session cookie is only issued once the code is accepted.
- **Lockout:** wrong codes count towards the same lockout as wrong passwords (5 attempts, then 15 minutes), and a correct password doesn't reset that count.
- **Storage:** the TOTP secret is sealed with SecretBox. Recovery codes are stored only as hashes. Codes can't be replayed.
- **Sessions:** turning MFA on signs out your other sessions.
- **Admin reset:** admins can **Reset MFA** for a user who lost their device. This signs them out.
- **Require it:** `SIGHTLINE_REQUIRE_MFA=1` makes MFA mandatory for local accounts. Until a user enrols, only the account and MFA APIs work for them.

## Notifications

Admin → Notifications. The channel types are:

- Slack incoming webhooks (`hooks.slack.com` only).
- Microsoft Teams Workflows/Power Automate webhooks (Adaptive Card).
- Generic HTTPS webhooks, public hosts only, signed with `x-sightline-signature: v1=HMAC-SHA256(secret, "<x-sightline-timestamp>.<body>")`. Reject requests more than 5 minutes old.
- Email via SMTP or Amazon SES.

Webhook URLs, signing secrets and SMTP passwords are sealed with SecretBox (KMS when configured). They are shown masked and never logged or audited.

**Routing rules:** anomaly (minimum impact, severities), budget threshold, forecast-over and over, and new high-value opportunity (minimum monthly saving). There is also a weekly digest (choose the weekday) and a test-send button (5 per minute per channel). Each event key and channel pair is deduped for 7 days by default, and each channel is limited to 20 messages an hour by default. Suppressed messages are audited.

**SES:** to send through SES, the app's runtime role needs `ses:SendEmail` on your verified identity. Add it yourself; the templates don't grant it.

## Scheduler

Scheduled jobs are `scan`, `alerts` (anomaly, budget and opportunity rules), `digest` and `all`. They run via `POST /api/cron/run?job=<job>` with the header `x-sightline-cron: <token>`. The token is `v1.<unix ts>.<nonce>.<HMAC-SHA256(SIGHTLINE_CRON_SECRET, "v1.ts.nonce.job")>`. It is valid for ±5 minutes, works for one job only and can be used once. Sessions and the API secret are not accepted on this endpoint. The endpoint returns 503 until `SIGHTLINE_CRON_SECRET` (32+ characters) is set.

- **In-account:** `deploy/in-account/scheduler` (CloudFormation or Terraform) creates EventBridge Scheduler schedules that call a small Lambda. The Lambda reads the secret from an SSM SecureString and calls the endpoint.
- **Self-hosted:** run `node scripts/cron-token.mjs alerts` from cron and send its output as the header.

Scheduled jobs never change AWS resources. Alerts only query cost data when a rule needs it.

## Jira

> Available in Sightline Enterprise, hosted or self-hosted through [SignalCost](https://signalcost.com).

## Allocation and reporting (slice 4)

All of this is read-only against AWS. Calculations are deterministic code; the AI only explains.

- **Virtual tags (`/aws/virtual-tags`).** A virtual tag (e.g. `Team`) is an ordered list of rules. Each rule has a value and one or more conditions (all must match) on account, service, region, usage type, resource ID or an existing tag, using `is one of`, `is not one of` or a glob pattern (`*`, `?`). The first matching rule wins, and lines no rule matches get the default value (`(unallocated)`). Rules are applied when a query runs, never written to AWS, so a change **backfills** all history. Turn backfill off to apply rules only from a date (earlier days show `(before rules)`). The preview shows cost per value and per rule for the last 30 days before you save. In CUR the rules compile to one parameterised `CASE` expression (globs use `regexp_like`, values are always Athena parameters). With Cost Explorer they run in memory over CE groups, which limits them to **two inputs** (dimensions or tag keys, counting the group-by) and **no resource ID rules**. Those views return 422 with a hint to set up CUR.
- **Budgets by virtual tag** (`/aws/budgets`, scope `vtag`): pick a virtual tag and one or more of its values. The rules are loaded server-side when the budget is evaluated, on both the CUR and Cost Explorer paths (the same CE limits apply).
- **Group by two dimensions** in the cost explorer (e.g. service then region, or virtual tag then account) and **group or filter by a virtual tag**.
- **Cost metrics:** unblended, net unblended, **amortized** and **net amortized**. Amortized follows the AWS CUR Query Library / CID definitions: Savings Plan covered usage uses `savings_plan_savings_plan_effective_cost`, RI usage uses `reservation_effective_cost`, only the unused part of SP commitments and RI fees is kept, and up-front fees are zeroed so nothing is counted twice. Net amortized uses the `net_*` columns, which exist in CUR only when your account has discounts (EDP/PPA). If those columns are missing from your table, Athena rejects the query (COLUMN_NOT_FOUND); use amortized instead. Cost Explorer maps these to `AmortizedCost` and `NetAmortizedCost`.
- **Showback (`/aws/showback`).** An allocation policy picks a virtual tag, lists teams (tag values, with an optional cost centre and owner) and defines shared pools: tag values whose cost is split **evenly**, **in proportion to direct cost**, or by **fixed percentages** (which must total 100). Splits use integer cents with the largest-remainder method, so the result reconciles to the cent. Values that are neither a team nor in a pool are listed as unassigned, never hidden. The CSV export neutralises spreadsheet formulas.
- **Unit costs (`/aws/unit-costs`).** A business metric (orders, active users, requests) gets daily values from a **CSV upload** (`date,value`, header optional), the **API** (`POST /api/unit-metrics/<id>/points` with `{ "points": [{ "date", "value" }] }` and the API secret, using `mode=merge|replace`), or a **CloudWatch metric** (`GetMetricData`, 1-day period, permission already in the read-only role). Cost is scoped by filters, and the charts show cost per unit by day, week or month. Days without a metric value (or a value of 0) are left out of the unit cost and listed, so a missing upload doesn't make units look cheap.
- **Saved reports (`/aws/reports`).** "Save as report" in the cost explorer stores the view (group-bys, metric, filters, tag or virtual tag) with a relative range (last N days, month to date, last month) or fixed dates. Report parameters are allow-listed and validated by the explorer's own parser. A report can be **scheduled** weekly or monthly to any enabled notification channel (email, Slack, Teams, webhook). Schedules run with the daily digest cron job and dedupe per period. "Send now" is a manual, confirmed action. **Email** destinations get the same report PDF as Download PDF attached (`Sightline-<slug>-report.pdf`); Slack/Teams/webhook stay text + link. Opt out with `schedule.attachPdf: false`.
  - **Folders.** Reports can sit in a folder (up to 3 levels, e.g. `Finance/Monthly close`); the list groups and filters by folder.
  - **Month-end forecast** (opt-in per report, for ranges that include today). Deterministic: the daily level is the mean of the last 14 complete days, adjusted by day-of-week factors once 28 days of history exist; month end = this month's complete days + the forecast from today to the last day of the month (today never below what's already spent), with an 80% range from the spread of recent days (±1.28σ√days). It runs one extra cost query over the last 28 days with the report's own filters and metric, and shows its method under "How this is calculated". Scheduled sends include the forecast line.
  - **Notes (annotations).** Editors add dated notes (≤ 280 characters, 100 per report) shown as markers on the chart and listed under it; notes inside the report's range are included in scheduled sends (latest four). Notes are audited and deleted with their report. API: `GET/POST /api/reports/<id>/annotations` (viewer / editor), `DELETE /api/reports/<id>/annotations/<noteId>` (editor).
- **Dashboards (`/aws/dashboards`)** combine saved reports, unit-cost charts and showback tables on one page.
- **PDF exports and share links** ([docs/exports-and-sharing.md](docs/exports-and-sharing.md)). "Download PDF" on a report or dashboard (viewer) renders the current figures as an A4 PDF: totals, forecast, a daily stacked chart, group table and notes. Scheduled report emails and Send now attach that same PDF (SMTP/SES; soft-fail if generation fails; skipped above 8 MB). Admins can publish a dashboard as a **read-only share link** for people without a Sightline login: a frozen snapshot behind a 256-bit token (only its SHA-256 is stored), expiring after 1-90 days (default 30), refreshable and revocable, with notes hidden unless included. Opening a link never runs a cost query. API: `GET /api/reports/<id>/pdf`, `GET /api/dashboards/<id>/pdf`, `GET/POST /api/dashboards/<id>/shares`, `PUT/DELETE /api/dashboards/<id>/shares/<shareId>` (admin); public `/share/<token>` and `/api/share/<token>/pdf`.
- **Query cost.** Each CUR view is one Athena query (about $5 per TB scanned, partition-pruned by billing period). Each Cost Explorer view is one or more `GetCostAndUsage` pages (about $0.01 each). Previews, showback and unit costs each run one query.

## Kubernetes cost (slice 5, OpenCost)

A separate module (`/kubernetes`), usable without the AWS or LLM modules. Sightline reads **OpenCost** running inside each cluster through one read-only call, `GET /allocation/compute` (daily steps, per container, idle included). It gets no kubeconfig, service account token or cluster role, and never changes the cluster. Install and least-privilege setup: `deploy/kubernetes/opencost/` (Helm values, NetworkPolicy, README). An optional auth-proxy token comes from `SIGHTLINE_OPENCOST_TOKEN`; it is never stored.

- **Cost allocation (`/kubernetes`):** cost per namespace, workload (`namespace/kind/name`), label, controller kind or cluster, with CPU, RAM and other cost. **Idle** cost (OpenCost's `__idle__`: provisioned but unrequested node capacity) and **shared namespaces** (default `kube-system`, set per cluster) are shown as their own rows or spread in proportion to direct cost. Totals are kept in integer units with largest-remainder splits, so rows always add up to the OpenCost total.
- **Virtual tags and showback:** every allocation becomes a cost line with tags `k8s:cluster`, `k8s:namespace`, `k8s:workload`, `k8s:controller_kind` and `k8s:label:<key>`, so ordinary virtual tag rules (condition "tag") map namespaces and labels to teams, and any showback policy on that virtual tag works over Kubernetes cost (pick both on `/kubernetes`).
- **Bill reconciliation (`/kubernetes/reconcile`):** compares OpenCost's total with billed EC2/EBS lines tagged with the node tag key (default `eks:cluster-name`, which EKS managed node groups set; activate it as a cost allocation tag) from CUR, or Cost Explorer as a fallback, in any metric including amortized. The EKS control plane (`AmazonEKS`) is shown separately because OpenCost doesn't price it. Status: match (within 5%), close (within 15%), gap, or no bill data, with the likely reasons.
- **Rightsizing (`/kubernetes/rightsizing`):** workloads using less than 60% of their CPU or memory request get a `CostOpportunity` (category `rightsize`, check `k8s.rightsize-requests`). Recommended request = peak usage × 1.3 (average × 1.8 when OpenCost has no peak), with floors of 10m CPU and 32Mi. Saving = OpenCost CPU/RAM cost × share of the request removed, scaled to a month; it is realised only when the autoscaler removes nodes. Confidence (0.2–0.85) falls with fewer days of data or no peak; memory cuts over 50% are medium risk.
- **API:** `/api/k8s/clusters` (admin writes; viewers don't see URLs), `/api/k8s/clusters/<id>/test` (admin, one GET), `/api/k8s/costs`, `/api/k8s/reconcile`, `/api/k8s/rightsizing` (viewer). Every page has a **Demo data** switch backed by a fixed 14-day demo cluster.

## LLM providers beyond Bedrock (slice 6)

> Available in Sightline Enterprise, hosted or self-hosted through [SignalCost](https://signalcost.com).

## IaC agent: savings as pull requests (Phases 0–7 and extended engines)

> Available in Sightline Enterprise, hosted or self-hosted through [SignalCost](https://signalcost.com).

## Anomaly seasonality

The detector can use a day-of-week baseline: expected cost = rolling mean × that weekday's factor, with variance from the seasonal residuals. `seasonality=auto` (the default) turns it on when there are at least 14 baseline days and the busiest weekday averages at least 1.3× the quietest. You can also force `weekly` or `none` (UI: "Weekly pattern"). Seasonal anomalies say "same-weekday-adjusted baseline".

## Local run

| URL | Purpose |
|-----|---------|
| `/` | Home |
| `/login` | Signed session cookie |
| `/aws/connect` | SaaS connect (single account or AWS Organization) |
| `/aws/opportunities` | FinOps opportunities |
| `/aws/findings` | Security findings + export |
| `/settings` | AI layer provider / model / key (optional) |

Env:

| Variable | Purpose |
|----------|---------|
| `SIGHTLINE_API_SECRET` | Required. API / UI auth |
| `SIGHTLINE_CURRENCY` | `USD` (default) or `GBP` |
| `SIGHTLINE_REGIONS` | Comma list of regions to scan, or `all` (default: discover via `ec2:DescribeRegions`) |
| `SIGHTLINE_REGION_CONCURRENCY` | Regions scanned in parallel (default 4, max 10) |
| `SIGHTLINE_ACCOUNT_CONCURRENCY` | Org scans: member accounts scanned in parallel (default 3, max 10) |
| `SIGHTLINE_MEMBER_ROLE_NAME` | Org scans: default member role name when the connection / request sets none (default `SightlineReadOnly`) |
| `SIGHTLINE_SCAN_RUN_STORE` | `file` (default, `.data/scan-runs.json` + `.data/scans/`) or `memory` (ignored when `DATABASE_URL` is set) |
| `DATABASE_URL` | Postgres connection string; enables the Postgres ScanStore (migrations auto-applied) |
| `SIGHTLINE_DB_SSL` / `SIGHTLINE_TENANT_ID` / `SIGHTLINE_DB_RETAIN_RUNS` | Postgres TLS (`require`), tenant id (default `default`), keep newest N runs (default: all) |
| `SIGHTLINE_SESSION_TTL_HOURS` | Session lifetime (default 12) |
| `SIGHTLINE_SESSION_SECRET` | Optional session signing secret (default: derived from `SIGHTLINE_API_SECRET`) |
| `SIGHTLINE_COOKIE_SECURE` | `true` / `false` forces the cookie `Secure` flag (default: on for https requests only) |
| `SIGHTLINE_KMS_KEY_ID` / `SIGHTLINE_KMS_REGION` | KMS key for envelope-encrypting stored secrets |
| `SIGHTLINE_ENCRYPTION_KEY` | Base64 32-byte local key for stored secrets (when no KMS key) |
| `SIGHTLINE_LLM_PROVIDER` | `none` (default) \| `bedrock` \| `openai` \| `openrouter` |
| `SIGHTLINE_LLM_MODEL` / `SIGHTLINE_LLM_API_KEY` / `SIGHTLINE_LLM_BASE_URL` / `SIGHTLINE_LLM_REGION` | AI layer model, key (never logged), OpenAI-compatible base URL, Bedrock region |
| `SIGHTLINE_LLM_TIMEOUT_MS` / `SIGHTLINE_LLM_MAX_RETRIES` | LLM timeout (default 30000) / retries (default 2) |
| `SIGHTLINE_LLM_STORE` | `file` (default, `.data/llm-*.json`) or `memory` |
| `AWS_REGION` / `AWS_DEFAULT_REGION` | Home region fallback |
| `SIGHTLINE_SCANNER_PRINCIPAL_ARN` | SaaS trust policy principal |

API body options for `POST /api/scan`: `regions`, `region` (legacy), `concurrency`, `connectionId` | `roleArn` + `externalId`, `credentialMode`, `forceFixtures`; org scans: `scope` (`account` | `organization`; defaults to `organization` for org connections), `accounts`, `includeAccounts`, `excludeAccounts`, `ouIds`, `memberRoleName`. `GET /api/scan` and `GET /api/scan/export` accept `?regions=eu-west-1,us-east-1&scope=organization&accounts=111111111111,222222222222`. Invalid account ids / OU ids / role names return HTTP 400.

## Shipped status and remaining work

See the [User Guide](docs/user-guide.md) for what is shipped. Database persistence, encrypted External IDs, Kubernetes cost, PDF/shares, FOCUS imports, forecast reports and the write API/Terraform provider are shipped, not future roadmap items.

Still outside the shipped set: a full async worker queue, Compute Optimizer/Cost Optimization Hub, Azure/GCP, universal FX and a Terraform Registry listing. Real AWS end-to-end acceptance remains deployment-specific.

## Status

Multi-account, multi-region FinOps: org accounts × regions, per-account and per-region status, cross-account cost summary. Security Finding + posture checks retained.

## Terraform PR cost (GitHub Action and Bitbucket Pipelines)

`actions/terraform-plan-cost` prices a Terraform plan in the customer's own CI and keeps **one** PR comment up to date: the monthly cost before and after for each changed resource, the change, a confidence level and caveats. Anything Sightline can't back with a verified AWS list price (usage-based resources, untabled types or regions, sensitive or unknown values) is listed as **not priced** with a reason and kept out of the totals, never guessed. Guide: `docs/terraform-pr-cost.md`.

- **Read-only:** it reads `terraform show -json` output you already produce. It never runs terraform, never calls AWS, never applies or merges. Prices are bundled. The only write is its own comment (GitHub: `pull-requests: write` + `contents: read`; Bitbucket: a repository access token with Pull requests: Read).
- **Priced:** EC2 instances (current and previous generation) with their root/EBS volumes, EBS gp2/gp3/io1/io2/st1/sc1, RDS MySQL/PostgreSQL/MariaDB (class, Multi-AZ, storage incl. gp3/io1 IOPS), NAT gateway hours, in us-east-1 and eu-west-2. CloudWatch log groups are usage-based, so a retention change is described, not priced.
- **Currency:** USD by default. GBP (or any code) uses the `fx-rate` you configure.
- **Optional gate:** `fail-on-increase` fails the check above a monthly increase.
- **Code:** `src/lib/plan-cost/`. `npm run build:action` rebuilds the bundled `dist/index.mjs`.
