# Sightline Developer Guide

This guide documents the shipped code of Sightline Community. It complements the [User Guide](user-guide.md), [complete environment reference](configuration.md), [API reference](api-reference.md) and [operator runbook](operations/runbook.md). No example below contains a real account ID, credential or production endpoint.

## 1. Architecture and trust boundaries

Sightline is a Next.js 16 / React 19 TypeScript app. App Router route groups separate public marketing/docs from the authenticated product. `src/proxy.ts` is Next 16's proxy gate; `src/lib/auth/route-access.ts` classifies routes. Route handlers authenticate again and enforce `src/lib/auth/rbac.ts` (default deny). Public documentation has a fixed file allowlist and no data/API calls.

| Layer | Source | Responsibility |
|---|---|---|
| Product modules | `src/lib/modules/registry.ts`, `src/app/(app)` | AWS, LLM and Kubernetes navigation, setup and feature pages |
| Scan orchestration | `src/lib/scan-engine/runner.ts`, `org-runner.ts` | Credentials, accounts × regions, bounded concurrency, failure isolation |
| Checks | `src/lib/scan-engine/checks` | Read-only evidence, selected posture findings and deterministic cost opportunities |
| Billing | `src/lib/billing`, `src/lib/cost-data` | CE economics, verified list prices, CUR/Athena SQL, query adapters and fallback |
| Allocation/reporting | `src/lib/allocation`, `unit-costs`, `reports`, `exports` | Ordered virtual tags, cent-reconciled showback, metrics, forecasts, notes, PDF and snapshots |
| Network flow cost | `src/lib/network-flow` | Read-only VPC topology, VPC Flow Logs (Athena, Logs Insights, S3) and CUR/CE data-transfer lines; classification, bill-capped attribution and opportunities ([guide](network-flow-cost.md)) |
| AI spend | `src/lib/ai-spend` | Bedrock bill, metrics and invocation-log reconciliation |
| AI explanation | `src/lib/llm` | Provider registry, minimised prompts, JSON validation and currency-figure post-check |
| Data | `src/lib/store`, `platform`, `security` | File/Postgres persistence, migrations, encryption, audit hash chains and rate limits |
| Delivery | `src/lib/notify`, `scheduler` | Signed/deduped notifications and jobs |
| Public integrations | `src/lib/public-api`, `terraform-provider-sightline`, `actions/terraform-plan-cost` | Scoped REST/MCP, FinOps-as-code provider and independent CI estimator |

The scan role never mutates customer infrastructure. Optional runtime integrations need separate limited capabilities: KMS encryption, Bedrock invocation, SES send, Athena result-prefix writes, notification sends and Sightline config writes. “Read-only” describes AWS analysis, not an absence of all side effects across the entire product. Keep these permissions separate and review egress.

Data flow: temporary credentials → account/region collectors → deterministic checks/economics → stored ScanResult/ScanRun → authenticated UI and allowlisted public-key projections. Explain operates on stored opportunities and cannot change their economics.

## 2. Build and self-host

Requirements: Node 22+ (package engine minimum is 20), npm with the lockfile, TLS termination, a durable volume or Postgres 14+, and tool binaries for the enabled IaC engines. The Terraform provider uses the Go version in its `go.mod`.

```sh
npm ci
npm test
npx tsc --noEmit
npm run lint
npm run build
npm start
```

Provision the Next.js app host, TLS and database yourself; `deploy/in-account` creates IAM roles, not a hosted application. Run in your own AWS account using a role/task identity, not long-lived customer access keys. Review `deploy/in-account/README.md`, scanner/member-role templates, optional CUR and scheduler packages. IAM setup commands create resources and require your own deployment approval; they are not read-only scan operations.

Production essentials:

- Set a strong `SIGHTLINE_API_SECRET` (32+ characters), separate session signing key, HTTPS public URL and `SIGHTLINE_COOKIE_SECURE=true`. Do not expose a plaintext HTTP login on a network.
- Set `DATABASE_URL`, TLS mode and tenant namespace consistently on every instance. Migrations run on first use, using a Postgres advisory lock. Audit writes are serialised to avoid chain forks.
- Prefer KMS envelope encryption for stored secrets. Production IaC host credentials require it. Set the KMS key policy/runtime permission for `GenerateDataKey` and `Decrypt` with the app's context; a variable alone does not grant access.
- File store under `.data/` and memory limits are not shared across instances. Postgres shares API rate-limit windows, but scan overlap locks are still process-local; do not run uncontrolled duplicate scan workers.
- Supply AWS SDK credentials through your runtime role. For development without AWS, use the public demo, explicit fixtures or Floci; do not rely on credential failure to prevent calls.
- Set only the necessary egress destinations: regional AWS APIs, your selected model/usage providers, notification endpoints and OpenCost. Tool validation may need package/provider/schema mirrors.
- Install Terraform/tflint, cfn-lint/cfn-guard, Helm/Kustomize/kubeconform only for engines you enable. Missing required tools block proposals, not bypass validation.

See [configuration](configuration.md) for every variable, and the [runbook](operations/runbook.md) for upgrades, backups, restore rehearsal, dual-key rotation and incident response. A separate provider/CI environment is described there; do not load all test/CI variables into the web app.

## 3. Persistence, encryption and migrations

`DATABASE_URL` selects Postgres for scan/config data unless a relevant test-memory override applies. File storage is the fallback. Scan runs, opportunities/findings and platform documents are tenant-scoped; this is a deployment namespace, not a claim of a hosted multi-tenant SaaS isolation control plane. Migrations in `db/migrations` are additive and recorded in `schema_migrations`.

SecretBox chooses KMS first, then an explicit 32-byte AES-256-GCM key, then a key derived from the API secret for ordinary local settings. Sealed values and External IDs never belong in git. API keys are different: they are SHA-256 hashed, never reversibly encrypted. Audit logs are append-only hash chains; database triggers reject update/delete.

During rotation, current keys encrypt new values; configured previous keys allow reads. Re-save stored secrets before removing previous keys. Moving away from an API-secret-derived key requires the old API secret to remain unchanged until re-save completes. Back up the store and usable encryption keys together. Do not disable the previous KMS key until you have verified all old values were re-sealed.

## 4. Authentication: choose the correct surface

| Surface | Authentication | Important distinction |
|---|---|---|
| Browser/app APIs | Signed HttpOnly session; local password or bootstrap secret login | Roles checked per operation; local users can require TOTP |
| Legacy app automation | `Authorization: Bearer $SIGHTLINE_API_SECRET` or `x-sightline-secret` | Admin-level, not least-privilege |
| Public REST `/api/v1/*` | `Authorization: Bearer slk_<id>_<secret>` | Granular scopes; app cookies/API secret are not accepted |
| MCP `/api/mcp` | Same scoped key in Authorization | Only tools matching that key's scopes are visible |
| Cron `/api/cron/run` | Separate signed `x-sightline-cron` token | API secret, cookies and scoped keys are not accepted |
| Snapshot `/share/<token>` | Possession of unexpired share URL | Frozen data, no live query; admin-created and revocable |
| `/api/v1/openapi.json`, `/docs` | None | Public documentation only, no account data |

Named local users use scrypt passwords, session versions, lockout, forced initial password change and optional/required TOTP. SSO (OIDC and SAML) is a Sightline Enterprise feature.

## 5. Public API quick start

1. Sign in as admin, open **Admin → API keys** (`/admin/api-keys`).
2. Create a named key with only the required scopes; optional expiry is 1–365 days. At most 50 active keys are allowed.
3. Copy it once into your client secret store. Only the hash persists; there is no retrieve-plaintext operation.
4. Start with `/api/v1/me`, then the required read endpoints. Grant `*:write` separately; writes never imply reads.
5. Rotate by creating a replacement, moving clients and revoking the previous key. Revocation/expiry applies immediately.

```sh
# Values are supplied by your secret manager, not committed to source.
export SIGHTLINE_HOST=https://sightline.example.com
curl --fail-with-body "$SIGHTLINE_HOST/api/v1/me" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
curl --fail-with-body "$SIGHTLINE_HOST/api/v1/opportunities?limit=20" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

Reports (`filter`), budgets (scope `kind: "filter"`) and virtual tag rules (`filter`) accept the [filter language](filter-language.md). `GET|POST /api/v1/filters/validate` checks an expression for any valid key and returns its canonical form, or `400` with the error's line and column.

All operations, query parameters, scopes, status codes and individual curl examples are in the [API reference](api-reference.md). The source is `V1_OPERATIONS` and `openApiDocument()` in `src/lib/public-api/openapi.ts`; `GET /api/v1/openapi.json` publishes it. The OpenAPI body schema is intentionally generic; the reference describes the actual shared parsers so clients do not mistake it for a complete generated SDK schema.

Write API supports **reports, virtual tags, budgets, dashboards, notification channels, notification routing rules, custom providers and unit metrics** (plus FOCUS CSV imports into a custom provider: `POST /api/v1/custom-providers/<id>/imports` with a `text/csv` body, `?dryRun=1` to preview; errors are 422 with line numbers and store nothing; and daily unit metric values: `POST /api/v1/unit-metrics/<id>/points` with JSON `{ "points": [{ "date", "value" }] }` or a `date,value` CSV, `?mode=merge|replace`; any invalid point stores nothing). Channel secrets (webhook URLs, signing secrets, SMTP passwords) are write-only: accepted on create/update, sealed at rest, never returned. PUT replaces editable fields, so send the full desired configuration; do not PATCH or blindly PUT a public GET response whose write-only fields are missing (omitted channel secrets keep the stored sealed value). Report channel IDs are accepted on write but removed from reads. Setting a schedule does not send immediately, but the digest job can later deliver it. Digest / rate-limit / dedupe stay Admin → Notifications. Read-only `GET /api/v1/gross-margin` (needs `costs:read` and `unit-metrics:read`) and `GET /api/v1/metric-connections` (`unit-metrics:read`; hints only, never keys). There are no scoped-key endpoints for scans that call AWS, unit metric syncs, metric connection writes, notification sends or test sends, share links, PDF download or IaC proposal. Config writes are audited as the calling key.

## 6. MCP server setup

Configure a Streamable HTTP client with the URL and secret header, using your client's own configuration syntax:

```json
{
  "url": "https://sightline.example.com/api/mcp",
  "headers": { "Authorization": "Bearer <key-from-secret-store>" }
}
```

```sh
curl --fail-with-body "$SIGHTLINE_HOST/api/mcp" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"finops","version":"1"}}}'
curl --fail-with-body "$SIGHTLINE_HOST/api/mcp" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
curl --fail-with-body "$SIGHTLINE_HOST/api/mcp" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_budgets","arguments":{}}}'
```

Protocols: 2025-06-18, 2025-03-26 and 2024-11-05. Transport returns JSON; there are no server-sent event streams, server sessions, resources or prompts. Notifications return HTTP 202. Request bodies above 64 KiB and JSON-RPC batches are refused. A browser Origin must match the request host. Use your proxy's trusted public Host configuration.

Read tools: `get_latest_scan`, `list_opportunities`, `list_iac_changes`, `list_reports`, `list_virtual_tags`, `list_budgets`, `list_dashboards`, `list_notification_channels`, `list_notification_rules`, `list_custom_providers`, `list_unit_metrics`, `get_unit_metric_points` (`id`), `list_metric_connections`, `get_gross_margin` (`metricId`, optional `start`/`end`/`costMetric`/`filter`/`policy`+`team`; needs `costs:read` and `unit-metrics:read`). Write tools: `create_report`, `update_report`, `delete_report`, `create_virtual_tag`, `update_virtual_tag`, `delete_virtual_tag`, `create_budget`, `update_budget`, `delete_budget`, `create_dashboard`, `update_dashboard`, `delete_dashboard`, `create_notification_channel`, `update_notification_channel`, `delete_notification_channel`, `create_notification_rule`, `update_notification_rule`, `delete_notification_rule`, `create_custom_provider`, `update_custom_provider`, `delete_custom_provider`, `import_custom_provider_csv` (`id`, `csv` text, optional `dryRun`/`spread`; small files only — MCP bodies are capped at 64 KiB), `clear_custom_provider_month` (`id`, `month`), `create_unit_metric`, `update_unit_metric`, `delete_unit_metric`, `put_unit_metric_points` (`id`, `points` [{ date, value }], optional `mode`), `clear_unit_metric_points` (`id`). Create/update tools wrap the object as `report`, `virtualTag`, `budget`, `dashboard`, `channel`, `rule`, `provider` or `metric`; updates/deletes also need `id`. `tools/list` returns schemas for permitted tools. Writes are marked non-read-only; deletes, CSV imports, month clears and unit metric point writes/clears destructive. Check `result.isError` even when the HTTP response is 200. The same per-key rate limit applies across REST and MCP.

## 7. Terraform provider: manage Sightline as code

This is a provider for **Sightline configuration**, not the AWS savings PR agent. Resources: `sightline_report`, `sightline_virtual_tag`, `sightline_budget`, `sightline_dashboard`, `sightline_notification_channel`, `sightline_notification_rule`, `sightline_custom_provider`, `sightline_unit_metric`; data source: `sightline_notification_channel` (look up a channel id by name). Channel secrets are write-only. It calls only the v1 API, not AWS. Tag `terraform-provider-sightline/vX.Y.Z` to publish a GitHub Release (see the [provider README](../terraform-provider-sightline/README.md)); it is not yet listed on the Terraform Registry (that needs a HashiCorp account, a GPG key and a public repo named `terraform-provider-sightline`). Until then, use that README for `dev_overrides`, a local plugin mirror, or installing a GitHub Release.

```sh
cd terraform-provider-sightline
go test ./...
go build -o terraform-provider-sightline
# Configure a local provider mirror/dev_overrides before terraform init/plan.
```

```hcl
terraform {
  required_providers {
    sightline = { source = "civilisedcoder/sightline" }
  }
}
provider "sightline" {
  host = "https://sightline.example.com"
  # Supply SIGHTLINE_API_KEY securely; never put a real key in HCL.
}
resource "sightline_budget" "monthly" {
  name          = "AWS monthly"
  amount        = 1000
  alert_percent = 80
  scope         = { kind = "total", values = [] }
}
```

Provider env: `SIGHTLINE_HOST`, `SIGHTLINE_API_KEY`. Grant both matching read and write scopes: refresh and import read remotely, so write-only keys are insufficient for a normal full Terraform workflow. `terraform import sightline_budget.monthly <budget-id>` / `terraform import sightline_dashboard.overview <dashboard-id>` / `terraform import sightline_notification_channel.slack <channel-id>` / `terraform import sightline_notification_rule.anomalies <rule-id>` / `terraform import sightline_custom_provider.datadog <cp-id>` / `terraform import sightline_unit_metric.orders <um-id>` adopts existing config. Channel `url` / `signing_secret` / `smtp_password` are WriteOnly and never enter state; rotate by setting them again. `sightline_custom_provider` manages the provider (name, currency, description) only, not its imported cost data; destroying it deletes that data. `sightline_unit_metric` manages the metric definition (name, unit, source, CloudWatch reference, cost scope) only; daily values are pushed through the points endpoint, and destroying it deletes them and any dashboard widgets showing the metric. No report schedule management yet. Reports updated through the provider do not preserve schedules via hidden channel IDs; manage ownership carefully rather than having UI schedules and Terraform fight.

## 8. Terraform PR cost check: GitHub and Bitbucket

This is independent of the running app/provider. It reads a Terraform plan JSON already produced in the customer's own CI, uses bundled verified AWS On-Demand prices and maintains its own PR comment. It does **not** run Terraform, call AWS, apply, merge or send plan JSON to Sightline.

Follow the complete [GitHub Actions and Bitbucket Pipelines examples](terraform-pr-cost.md). For GitHub, pin `civilisedcoder/sightline-oss/actions/terraform-plan-cost` to a full commit SHA, grant contents read and pull-requests write, and provide `plan-json`. Set `comment: false` for a no-comment job. Fork PRs can retain the summary when commenting is denied. Never use privileged `pull_request_target` to execute untrusted fork code.

For Bitbucket, run the pinned, checksum-verified bundled Node file after your own plan. Secure the repository token in `SIGHTLINE_BITBUCKET_TOKEN`; repository/workspace/PR context comes from Pipelines. The current documentation records an Atlassian scope discrepancy: start with Pull requests Read, and if comments are denied do not silently broaden access. Review Write's merge capability and branch restrictions before an operator approves it. The source repository is private, so the sample raw download/action reference requires access or an approved internally mirrored copy; an anonymous public download will not work.

Pricing covers tabled EC2, EBS, RDS and NAT hours in us-east-1/eu-west-2. Untabled/sensitive/unknown/usage-based components are Not priced and excluded, never guessed. USD is default; GBP requires your explicit `fx-rate` (currency units per USD). Set `fail-on-increase` to gate priced monthly increases, but inspect unpriced counts: a passing priced-total gate is not proof that total real spend cannot increase. Pin dependencies and treat the plan file as sensitive, even though the comment is minimised.

## 9. IaC git-host setup and safety gates

> Available in Sightline Enterprise, hosted or self-hosted through [SignalCost](https://signalcost.com).

## 10. Webhooks, notifications and scheduled jobs

Sightline's generic notification webhook is **outbound**, not a git-host push receiver. Configure it in Admin → Notifications. Payload is `{source:"sightline",version:1,event:{type,key,title,summary,lines,severity,amount,currency,link,data?}}`. Verify `x-sightline-signature` using HMAC-SHA256 of `<x-sightline-timestamp>.<raw-body>` with the shared signing secret; compare against `v1=<hex>`, use a constant-time comparison and reject a timestamp older than five minutes. Preserve the raw body bytes, dedupe by event key and return a normal success response only after you accept delivery. The signing secret/webhook URL is sealed and masked.

`POST /api/cron/run?job=scan|alerts|digest|all` takes `x-sightline-cron`. Tokens are `v1.<unix-seconds>.<nonce>.<HMAC-SHA256(secret,"v1.ts.nonce.job")>`, bound to one job, valid within ±5 minutes and single-use. Generate them using the supplied script, not the API secret:

```sh
# Run on a trusted cron host with SIGHTLINE_CRON_SECRET provided securely.
TOKEN=$(node scripts/cron-token.mjs digest)
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/cron/run?job=digest" \
  -H "x-sightline-cron: $TOKEN"
```

The AWS scheduler package uses EventBridge Scheduler → Lambda → endpoint, reading its secret from SSM SecureString. Digest processes scheduled reports. Jobs do not change AWS resources.

## 11. Tests, Floci and verification limits

```sh
npm test
npx tsc --noEmit
npm run lint
npm run build
npm run test:terraform-provider
```

Unit/fixture tests cover pure economics, auth, payload minimisation, parser failures, host write policies and mocked integrations. No network credentials should be necessary. Some tool-dependent tests intentionally skip when binaries are absent; a passing mocked suite does not imply those tools ran.

```sh
npm run test:floci
npm run test:real
SIGHTLINE_E2E_TF_MIRROR=/path/to/provider-mirror npm run test:e2e:terraform
PGURL=postgres://user@localhost:port bash scripts/rehearse-runbook.sh
```

Read [Floci setup, isolation and limitations](testing/floci.md) first. It uses a loopback-only emulator endpoint, explicit fake credentials and blocked external egress. Never point it at real AWS. It covers IAM/External ID denials, two-region resource reads, KMS/rotation, Terraform in-place/replacement checks, PR-cost plan estimation and optional Bedrock-log parsing. Floci's billing values are synthetic; Athena needs Docker, and Compute Optimizer/Bedrock catalogue/aged-resource and org-policy fidelity are not proven.

`test:real` covers real CDK, kubeconform, Postgres and opt-in Terraform fixtures when their prerequisites are provided. Terraform's local mock test needs a provider mirror. Runbook rehearsal creates/dumps/restores a scratch database; never target production. `SIGHTLINE_REAL_GUARD=1` opts into real cfn-guard tests in the normal suite. No test should spend AWS money or write a live customer git host without a separately approved controlled acceptance test.

For UI verification, build/start locally in a clean environment without cloud credentials; use `/demo` or explicit `demo=1` queries. Capture both desktop and mobile, block browser egress and redact account IDs/ARNs before storing screenshots. `scripts/capture-product.mjs` documents the reproducible capture and HTTP/UI smoke checks for this documentation release.

## 12. Contributing and extending

- Keep commits small and use a new branch/PR. Never include `.env`, `.data`, Terraform state/plan secrets, real account IDs/ARNs or host credentials.
- Add tests before changing business/security behavior. Run tests, type check, lint and production build; build the cost Action bundle when changing estimator/CLI code (`npm run build:action`). Go-test provider changes.
- Add/check RBAC entries for every new API method. Use the shared validators/ConfigError path so bad input returns 400 instead of leaking SDK internals with 500.
- New public API operations go into `V1_OPERATIONS`, handlers, scopes and MCP if intended. Regenerate reference sections with `npx tsx scripts/generate-api-reference.ts`; tests reject stale generated API/RBAC tables.
- Public docs are checked-in Markdown, rendered from the fixed `src/lib/docs/catalog.ts` allowlist. Never expose arbitrary filesystem paths or render raw HTML. Extend the allowlist to publish a guide; do not publish operational evidence/secret files indiscriminately.
- New modules belong in the registry with route space/nav/config; new scan checks declare regional/global scope and use batched metrics. Savings need verified price/billing provenance; absent information must stay Unknown.
- New model providers implement the LLM registry interface with bounded timeout/retry; keep payload redaction and the deterministic figure post-check. Usage collectors are separate from inference providers.

## 13. Known limits and acceptance checklist

Do not claim GA from fixtures alone. Test your actual identity provider, git-host installation permissions/protection, real CUR schema/data, payer/member role chaining, KMS policies, email/notification channels and chosen model under controlled approvals. Verify currency labels, partial failures, revoked credentials, rate limits, backup restore and mobile navigation. Read-only AWS calls and model services can still cost money; budget and approve live tests separately.

Not implemented: Azure/GCP scans, native SaaS billing connectors (Sightline Enterprise), universal FX, a Terraform Registry listing (GitHub Release machinery is shipped), write APIs for all UI resources, a full async scan queue and comprehensive real-host integration coverage.
