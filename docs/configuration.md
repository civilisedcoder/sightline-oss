# Environment reference

Verified against runtime source, scripts, the Terraform provider and the operator runbook. Set secrets with your runtime secret manager; never check an actual value into git. App runtime settings, independent CI/provider settings and test controls are separated below. Saved UI settings can override environment defaults (notably explainer and setup).

## Runtime and storage

| Variable | Meaning and default |
|---|---|
| `DATABASE_URL` | Postgres connection string. When present, selects Postgres rather than file storage (subject to test memory overrides). Keep credentials in a secret store. |
| `SIGHTLINE_DB_SSL` | `require` or `true` enables certificate-verified TLS in the Postgres adapters; inspect your database certificate/proxy policy. Other values do not enable this flag. |
| `SIGHTLINE_DB_RETAIN_RUNS` | Postgres scan retention count; unset keeps all runs. Does not configure platform audit retention. |
| `SIGHTLINE_MIGRATIONS_DIR` | Override migrations directory; default `db/migrations` under the app working directory. |
| `SIGHTLINE_TENANT_ID` | Store namespace; default `default`. Keep consistent across instances. Not a hosted tenant provisioning API. |
| `SIGHTLINE_PLATFORM_STORE` | `memory` forces ephemeral platform storage for tests; otherwise Postgres with DATABASE_URL, file fallback without it. |
| `SIGHTLINE_SCAN_RUN_STORE` | `memory` for ephemeral scan tests; file default without DATABASE_URL. Also used as a fallback switch by platform storage. |
| `SIGHTLINE_LLM_STORE` | `memory` makes explainer config/cache ephemeral; file is default. This is separate from provider usage-source configuration. |
| `SIGHTLINE_PUBLIC_URL` | External HTTPS base URL for notification/report links. Configure behind a trusted reverse proxy. |
| `PORT` | Next.js listening port (`npm start -- -p ...` also works). Standard Next setting, not a Sightline secret. |
| `SIGHTLINE_STANDALONE` | Build time only: `1` makes `next build` emit the self-contained server the [Dockerfile](../Dockerfile) packages. Leave unset for `npm start`. |
| `NODE_ENV` | Next runtime/build mode. Production disables the local IaC sealing escape hatch and normally refuses emulator endpoint overrides. |

## Container and quickstart

| Variable | Meaning and default |
|---|---|
| `SIGHTLINE_IMAGE` | Image `docker-compose.yml` runs; default `ghcr.io/civilisedcoder/sightline:latest`. `docker compose up --build` builds it from this checkout instead. |
| `SIGHTLINE_PORT` | Host port Compose publishes (default 3000); the container always listens on 3000. |
| `SIGHTLINE_PULL` | `1` makes `scripts/quickstart.sh` use the published image instead of building locally. |
| `SIGHTLINE_E2E_PORT` | Base host port for `scripts/e2e/oss-smoke.sh` (default 33000; docker/compose/kind use +1/+2/+3). |
| `SIGHTLINE_E2E_ROLE_ARN` | Read-only role the smoke test connects (default `arn:aws:iam::000000000000:role/SightlineReadOnly` in Floci). |
| `SIGHTLINE_E2E_EXTERNAL_ID` | External ID the smoke test uses with that role (default `floci-external-id-1234`, seeded by `scripts/floci/seed.sh`). |
| `SIGHTLINE_E2E_POSTGRES` | `1` makes the kind path of `scripts/e2e/oss-smoke.sh` install the bundled Postgres (needs working kube-proxy ClusterIP). The default is file storage. |
| `POSTGRES_PASSWORD` | Password of the bundled Postgres container (Compose only). `scripts/quickstart.sh` generates one into `.env`. |

## Licence (open core)

| Variable | Purpose |
|---|---|
| `SIGHTLINE_LICENSE_KEY` | Sightline Enterprise licence key (a signed token). Unset: the AGPL-3.0 core runs with every enterprise feature off. Verified offline against the public keys in `src/lib/licensing/public-keys.ts`; never logged or returned. See [open core](design/open-core.md). |
| `SIGHTLINE_LICENSE_FILE` | Path to a file holding the licence key, used when `SIGHTLINE_LICENSE_KEY` is unset (for example a mounted secret). |

## Login and encryption

| Variable | Meaning and default |
|---|---|
| `SIGHTLINE_API_SECRET` | Required admin/bootstrap and legacy app-API secret, at least 32 random characters. Also fallback session/encryption key input; use separate keys in production. |
| `SIGHTLINE_SESSION_SECRET` | Optional separate session HMAC secret; otherwise API secret. Rotating it invalidates sessions. |
| `SIGHTLINE_SESSION_TTL_HOURS` | Session duration; default 12 hours; positive values capped at 720 hours (30 days), invalid/nonpositive uses default. |
| `SIGHTLINE_COOKIE_SECURE` | `true` or `false` forces Secure cookie flag. Default follows HTTPS/request proxy protocol; set true in production, not false to bypass TLS. |
| `SIGHTLINE_BREAK_GLASS` | `1` re-enables local admin-secret login for recovery. Remove after recovery. |
| `SIGHTLINE_REQUIRE_MFA` | `1` requires named local users to enrol TOTP; pending users are restricted to account/MFA actions. |
| `SIGHTLINE_OIDC_PROVIDER` | Sightline Enterprise SSO: provider label (`generic`, or the supported UI provider choice). The `SIGHTLINE_OIDC_*` variables do nothing without Enterprise. |
| `SIGHTLINE_OIDC_ISSUER` | OIDC issuer URL. Enables env-managed OIDC when client ID is also present; must match token issuer. |
| `SIGHTLINE_OIDC_CLIENT_ID` | OIDC client ID/audience. |
| `SIGHTLINE_OIDC_CLIENT_SECRET` | OIDC client secret; optional depending on IdP/client setup. Never commit. |
| `SIGHTLINE_OIDC_GROUPS_CLAIM` | Claim name for group-role mapping, overriding stored group claim when set. |
| `SIGHTLINE_KMS_KEY_ID` | KMS key ID/ARN for envelope encryption. Preferred; required for production IaC credentials. Runtime needs matching GenerateDataKey/Decrypt access. |
| `SIGHTLINE_KMS_REGION` | KMS client region; falls back to AWS_REGION/AWS_DEFAULT_REGION. |
| `SIGHTLINE_KMS_KEY_ID_PREVIOUS` | Comma-separated previous KMS keys, read-only during rotation. New writes use current key. |
| `SIGHTLINE_ENCRYPTION_KEY` | Base64 of exactly 32 random bytes for local AES-256-GCM sealing when KMS is not set. |
| `SIGHTLINE_ENCRYPTION_KEY_PREVIOUS` | Comma-separated prior base64 local keys for dual-key reads. Remove after all secrets are re-saved. |
| `SIGHTLINE_IAC_ALLOW_LOCAL_SEAL` | `1` permits local sealing for IaC development only. Ignored with NODE_ENV=production; not a production workaround. |

## AWS, billing and AI spend

| Variable | Meaning and default |
|---|---|
| `AWS_REGION` | SDK home-region fallback, and several service-specific fallbacks. Prefer explicit regional configuration. |
| `AWS_DEFAULT_REGION` | Secondary SDK/home-region fallback where supported. |
| `AWS_ACCESS_KEY_ID` | Standard AWS SDK credential-chain input. Prefer runtime roles; use only fake test credentials for Floci. |
| `AWS_SECRET_ACCESS_KEY` | Standard SDK credential input; secret. Do not put in source or screenshots. |
| `AWS_SESSION_TOKEN` | Standard SDK temporary-session credential input; secret. |
| `AWS_PROFILE` | Standard SDK shared-profile selection for developer environments. Do not load a real profile during fixture/emulator tests. |
| `AWS_EC2_METADATA_DISABLED` | Standard SDK flag: `true` prevents metadata credential discovery in local tests. |
| `SIGHTLINE_SCANNER_PRINCIPAL_ARN` | Optional. Trusted scanner principal shown in connection/setup templates and the role onboarding kit. When unset, Sightline calls `sts:GetCallerIdentity` with its own credentials and uses that identity (an assumed-role session is mapped to its IAM role; an IAM user is used as is), cached for 10 minutes. Does not itself attach or assume runtime credentials. |
| `SIGHTLINE_SCANNER_ROLE_ARN` | Legacy fallback for displayed scanner principal when SCANNER_PRINCIPAL_ARN is absent. Not a local-mode auto-assume setting. |
| `SIGHTLINE_MEMBER_ROLE_NAME` | Default organization member role; `SightlineReadOnly` when not supplied by request/connection. |
| `SIGHTLINE_REGIONS` | Comma-separated regions or `all`; explicit request takes precedence, otherwise enabled-region discovery/home fallback. |
| `SIGHTLINE_REGION_CONCURRENCY` | Default 4 regions in parallel, maximum 10. |
| `SIGHTLINE_ACCOUNT_CONCURRENCY` | Default 3 org accounts in parallel, maximum 10; orchestration bounds region work across accounts. |
| `SIGHTLINE_EC2_IDLE_LOOKBACK_HOURS` | Optional shortened EC2 idle lookback, integer 1–335 hours; flagged low confidence. Normal path uses 14 days. |
| `SIGHTLINE_CURRENCY` | USD default, GBP supported for fixture/preference paths. Not an automatic FX engine: live verified USD list-price estimates stay USD. CI Action currency input has separate explicit FX semantics. |
| `SIGHTLINE_COMMITMENTS` | `off` or `none` disables commitment recommendations in scan collection; default enabled when eligible. |
| `SIGHTLINE_CUR_DATABASE` | CUR Glue database. Set with workgroup; invalid/incomplete env config is not used. |
| `SIGHTLINE_CUR_TABLE` | CUR table, default `cur_data`. |
| `SIGHTLINE_CUR_WORKGROUP` | Athena workgroup with restricted query/result-prefix access. |
| `SIGHTLINE_CUR_REGION` | Athena/CUR region; default AWS_REGION, then us-east-1. |
| `SIGHTLINE_AI_SOURCES` | Controls Bedrock AI-spend scan collectors; off/none disables. See registry for source selection. |
| `SIGHTLINE_AI_LOOKBACK_DAYS` | AI spend lookback; default 30, clamped 7–90 days. |
| `SIGHTLINE_AI_ATTRIBUTION_TAGS` | Comma-separated activated cost-allocation tags, up to five. Empty means no configured live attribution tags; fixtures have defaults. |
| `SIGHTLINE_BEDROCK_INVOCATION_LOGS` | Off by default. `auto` discovers S3 logging config; or comma-separated `region=s3://bucket/prefix` destinations. |
| `SIGHTLINE_BEDROCK_LOG_METADATA_KEYS` | Up to five requestMetadata keys; empty uses automatic selection from logs. |
| `SIGHTLINE_BEDROCK_LOG_MAX_OBJECTS` | Log-object cap, default 5000, clamped 1–50000; truncation is reported. |
| `SIGHTLINE_BEDROCK_LOG_MAX_OBJECT_MB` | Per-object compressed/decompressed MiB cap, default 50, clamped 1–500. |
| `SIGHTLINE_FLOW_LOGS_SOURCE` | Network flow cost source when not set in the AWS setup: `athena`, `logs-insights` or `s3`. Empty = not configured. See [Network flow cost](network-flow-cost.md). |
| `SIGHTLINE_FLOW_LOGS_REGION` | Region of the flow-log table, log groups or bucket; default AWS_REGION, then us-east-1. |
| `SIGHTLINE_FLOW_LOGS_DATABASE`, `SIGHTLINE_FLOW_LOGS_TABLE`, `SIGHTLINE_FLOW_LOGS_WORKGROUP` | Athena source: Glue database, flow-log table and workgroup (reuse `sightline-cur`). |
| `SIGHTLINE_FLOW_LOGS_PARTITION` | Athena partition style: `none`, `dt-dash`, `dt-slash`, `day-slash` or `ymd`. Without a partition or `start` column the query is refused. |
| `SIGHTLINE_FLOW_LOGS_LOG_GROUPS` | Logs Insights source: comma-separated log groups, up to 50. |
| `SIGHTLINE_FLOW_LOGS_BUCKET`, `SIGHTLINE_FLOW_LOGS_PREFIX`, `SIGHTLINE_FLOW_LOGS_HIVE` | S3 source: delivery bucket, optional prefix and `true` for Hive-style paths. |
| `SIGHTLINE_OPENCOST_TOKEN` | Optional bearer token for OpenCost auth proxy, taken from environment and never stored in cluster config. |

## Optional model explanations

| Variable | Meaning and default |
|---|---|
| `SIGHTLINE_LLM_PROVIDER` | `none` default, `bedrock`, `openai` or `openrouter`. Saved settings override env by field/provider rules. |
| `SIGHTLINE_LLM_MODEL` | Model/inference-profile ID. Required for Bedrock; OpenAI/OpenRouter transports have defaults. Use an available approved model. |
| `SIGHTLINE_LLM_API_KEY` | Inference provider key (not a usage collector key); optional for localhost OpenAI-compatible transport. Bedrock uses runtime AWS identity. |
| `SIGHTLINE_LLM_BASE_URL` | OpenAI-compatible API base. HTTPS required except localhost; credentials in URLs are refused. |
| `SIGHTLINE_LLM_REGION` | Bedrock explainer region, otherwise AWS region fallback. |
| `SIGHTLINE_LLM_TIMEOUT_MS` | Default 30000; clamped 1000–120000 ms. |
| `SIGHTLINE_LLM_MAX_RETRIES` | Default 2, clamped 0–5; transient retry with backoff and Retry-After. |
| `SIGHTLINE_LLM_HTTP_REFERER` | Optional OpenRouter HTTP-Referer header. |
| `SIGHTLINE_LLM_APP_TITLE` | Optional OpenRouter X-Title; default Sightline. |
| `SIGHTLINE_CFN_TEMPLATE_URL` | Public https S3 URL of `deploy/customer-role/sightline-read-only-role.yaml`. When set (and an S3 https URL), the AWS setup guide shows a one-click CloudFormation **Launch stack** link with the External ID and scanner principal prefilled. Unset: the button is hidden; use Download template or the CLI. Does not deploy web hosting. |
| `SIGHTLINE_LLM_CFN_TEMPLATE_URL` | HTTPS Bedrock read-only role template URL for LLM wizard quick-create links. |

## IaC and tool paths

| Variable | Meaning and default |
|---|---|
| `SIGHTLINE_IAC_SELF_HOSTED_HOSTS` | Comma-separated host[:port] allowlist for self-managed GitLab/Bitbucket DC. HTTPS, controlled DNS only; no IP literals, localhost or .internal suffix. |
| `SIGHTLINE_IAC_SPECIALIST` | `on` (or supported truthy equivalent) plus per-repo opt-in enables optional Terraform LLM-assisted edits; off by default. |
| `SIGHTLINE_TERRAFORM_BIN` | Terraform executable path; default terraform. |
| `SIGHTLINE_TFLINT_BIN` | tflint executable; default tflint. |
| `SIGHTLINE_TF_CLI_CONFIG_FILE` | Trusted Terraform CLI config, forwarded to sandbox for provider mirror configuration. Default unset. |
| `SIGHTLINE_TF_PLUGIN_CACHE_DIR` | Terraform provider cache directory forwarded into sandbox. Default unset. |
| `SIGHTLINE_CFN_LINT_BIN` | cfn-lint executable; default cfn-lint. |
| `SIGHTLINE_CFN_GUARD_BIN` | cfn-guard executable; default cfn-guard. |
| `SIGHTLINE_HELM_BIN` | Helm executable; default helm. |
| `SIGHTLINE_KUSTOMIZE_BIN` | Kustomize executable; default kustomize. |
| `SIGHTLINE_KUBECONFORM_BIN` | kubeconform executable; default kubeconform. |
| `SIGHTLINE_KUBECONFORM_SCHEMA_DIR` | Offline schema directory for kubeconform. Default unset; configure a controlled schema mirror when egress is restricted. |
| `PYTHONUSERBASE` | Passed to cfn-lint environment (default ~/.local) to locate a user-installed Python tool. This is not a cloud credential. |

## Cron, Terraform provider and cost CI (not all web-app settings)

| Variable | Meaning and default |
|---|---|
| `SIGHTLINE_CRON_SECRET` | At least 32 characters, distinct from API secret; HMAC key for one-job, one-use cron tokens. |
| `SIGHTLINE_URL` | Scheduler Lambda/cron example target URL. Distinct from web app SIGHTLINE_PUBLIC_URL. |
| `SIGHTLINE_HOST` | Terraform provider/client target base URL. Supply HTTPS for production. |
| `SIGHTLINE_API_KEY` | Scoped slk_ key for Terraform provider/client. Distinct from SIGHTLINE_API_SECRET. |
| `SIGHTLINE_PLAN_JSON` | CI estimator path to terraform show -json output; --plan-json/Action input take precedence. |
| `SIGHTLINE_FX_RATE` | CI estimator currency units per USD; required for non-USD output. |
| `SIGHTLINE_AWS_REGION` | CI fallback resource region when the plan cannot resolve it. Not a scanner region setting. |
| `SIGHTLINE_FAIL_ON_INCREASE` | CI priced monthly-delta threshold; no gate if unset. |
| `SIGHTLINE_COMMENT` | CI comment mode; default auto; false disables commenting. See CLI for github/bitbucket modes. |
| `SIGHTLINE_OUTPUT` | Optional CI path to write the rendered Markdown report (--output); unset writes no extra report file. |
| `SIGHTLINE_TITLE` | CI comment title; distinct titles maintain separate comments for different roots. |
| `SIGHTLINE_BITBUCKET_TOKEN` | Secured repository token for CI cost comments, not the IaC connection store. |
| `SIGHTLINE_GITHUB_TOKEN` | CI fallback for github-token input; prefer the runner-provided token with minimal PR-comment access. |
| `SIGHTLINE_PR_NUMBER` | CI optional PR number override (same as --pr-number); otherwise event context. |

## Price data, release check and version

See [Pricing data](pricing-data.md) and [Upgrading Sightline](upgrading.md).

| Variable | Meaning and default |
|---|---|
| `SIGHTLINE_PRICING_SYNC` | `on` (default): the app refreshes AWS Price List and LLM list prices by itself, weekly. `external`: only the CLI (`npm run pricing:sync`), the signed cron endpoint (`job=pricing`) or **Admin → Pricing data → Sync now**. `off`: bundled prices only (air-gapped). |
| `SIGHTLINE_PRICING_SYNC_CRON` | 5-field cron in UTC (for example `17 3 * * 0`) instead of the interval. Invalid values fall back to the interval with a warning on the Pricing data page. |
| `SIGHTLINE_PRICING_SYNC_INTERVAL_HOURS` | Hours between syncs; default 168 (weekly), 1-2160. A failed sync is retried after 6 hours. |
| `SIGHTLINE_PRICING_REGIONS` | Comma-separated regions to sync exactly. Default: the bundled regions plus `AWS_REGION` and `SIGHTLINE_REGIONS` (max 20). |
| `SIGHTLINE_PRICING_BEDROCK_REGIONS` | Regions for Bedrock token prices. Default: `us-east-1`, `us-west-2`, `eu-west-1` plus the regions above. |
| `SIGHTLINE_PRICING_AWS_BASE_URL` | Mirror of `https://pricing.us-east-1.amazonaws.com` serving the same `/offers/v1.0/aws/...` paths. `https` only (`http` for localhost). |
| `SIGHTLINE_PRICING_FEED_URL` | URL of the signed Sightline LLM price feed, or `off`. Default: `https://signalcost.com/sightline/pricing/llm-prices.jws`. Verified against the built-in Ed25519 public key wherever it comes from. |
| `SIGHTLINE_PRICING_MAX_CHANGED_PCT` | Guard: reject a source when more than this share of its prices moved by more than the threshold below; default 20. |
| `SIGHTLINE_PRICING_CHANGE_THRESHOLD_PCT` | Guard: what counts as a large move; default 25 (%). Any change over 10x is always rejected. |
| `SIGHTLINE_PRICING_MAX_MISSING_PCT` | Guard: reject a source missing more than this share of known prices; default 20. Prices the bundled tables have are always required. |
| `SIGHTLINE_PRICING_FEED_KEY` | Not read by the app. The name of the maintainers' CI secret holding the private price-feed signing key (see [Pricing data](pricing-data.md#keys)); you never set it. |
| `SIGHTLINE_UPDATE_CHECK` | `off` disables the weekly release check. Default on; it sends no identifiers. |
| `SIGHTLINE_UPDATE_URL` | Release source. Community default: the GitHub releases API of the public repository. Enterprise default: the signed release manifest at `https://signalcost.com/sightline/enterprise/releases/latest.jws` (set this only to use a mirror). A GitHub `releases/latest` API URL is read as GitHub; anything else must be a signed manifest. |
| `SIGHTLINE_UPDATE_CHECK_INTERVAL_HOURS` | Hours between release checks; default 168. A failed check is retried after 24 hours. |
| `SIGHTLINE_BACKGROUND_JOBS` | `off` stops the in-process scheduler that runs the price sync and release check (first tick 90 seconds after start, then every 10 minutes). The cron endpoint still works. |
| `SIGHTLINE_BUILD_SHA` | Git commit shown on the About page and in `/api/v1/version`. Docker build argument (CI and `scripts/upgrade.sh --source` set it); also read at runtime. |
| `SIGHTLINE_BUILD_DATE` | Build time (ISO 8601) shown with the commit. Docker build argument; defaults to the time of `next build`. |
| `SIGHTLINE_BAKED_BUILD_SHA` | Set by `next.config.ts` at build time from `SIGHTLINE_BUILD_SHA` or `git rev-parse`; not an operator setting. |
| `SIGHTLINE_BAKED_BUILD_DATE` | Set by `next.config.ts` at build time; not an operator setting. |
| `NODE_USE_ENV_PROXY` | Standard Node setting: `1` makes outbound requests (price sync, release check) honour `HTTPS_PROXY` / `NO_PROXY`. |

## Local tests only

| Variable | Meaning and default |
|---|---|
| `SIGHTLINE_AWS_ENDPOINT` | Emulator origin, off by default. Applied explicitly to AWS clients; never use for real production scans. Loopback only, unless the host is listed in `SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS`. |
| `SIGHTLINE_AWS_ENDPOINT_ALLOW_PROD` | `1` allows the emulator override in a production-build local test. Never set in a real production deployment. |
| `SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS` | Comma-separated extra hostnames the emulator URL may use (Compose, kind). Only a single DNS label (e.g. `floci`), `host.docker.internal`, Kubernetes `*.svc.cluster.local` names, or an RFC1918 / loopback IP. Never a public domain. |
| `SIGHTLINE_FLOCI` | `1` enables Floci test assertions. The runner sets it. |
| `SIGHTLINE_FLOCI_SEED` | Floci test seed-output path; runner sets it. It contains fake simulator identifiers only. |
| `SIGHTLINE_TF_MIRROR` | Floci runner AWS-provider mirror directory for offline Terraform checks. |
| `SIGHTLINE_E2E_TERRAFORM` | `1` enables opt-in real Terraform local-mock tests; npm test:e2e:terraform sets it. |
| `SIGHTLINE_E2E_TF_MIRROR` | Provider mirror for real Terraform E2E tests; no real AWS backend. |
| `SIGHTLINE_E2E_CDK` | `1` opts into real CDK fixture synthesis (locked npm install; no deploy). |
| `SIGHTLINE_TEST_PG_URL` | Opt-in disposable scratch Postgres URL for the real concurrency tests. The tests drop its public schema; never use an existing app/production database. |
| `SIGHTLINE_REAL_GUARD` | Harness-only switch to the real Guard runner inside the installed-binary test. Leave unset for npm test: that test sets and clears it itself; globally setting it bypasses mocks in unrelated assertions. |
| `PGURL` | Runbook rehearsal scratch Postgres base URL. Script creates/drops rehearsal databases; never target production. |

## Names in old documentation that are not runtime switches

| Variable | Meaning and default |
|---|---|
| `SIGHTLINE_BRANCH_PREFIX` | Not read from env. Branch prefix is fixed to sightline/ by code; cannot be changed to bypass host policy. |
| `SIGHTLINE_SCOPE` | Only a module-registry descriptor, not consumed as a scan env setting. Set scope in the connection/setup or scan request. |
| `SIGHTLINE_ACCOUNT` | No runtime reader. Use connected account/ambient identity or request fields, not this variable. |

## Standard runner variables and dynamic Action inputs

The CI estimator also reads runner-owned `GITHUB_ACTIONS`, `GITHUB_TOKEN`, `GITHUB_REPOSITORY`, `GITHUB_EVENT_PATH`, `GITHUB_API_URL`, `GITHUB_STEP_SUMMARY`, `GITHUB_OUTPUT`, `BITBUCKET_BUILD_NUMBER`, `BITBUCKET_PR_ID`, `BITBUCKET_WORKSPACE` and `BITBUCKET_REPO_SLUG`. Do not spoof them to grant more access. GitHub Action inputs are exposed as `INPUT_<UPPERCASE-NAME>` (hyphens retained), and flags win over Action inputs, which win over `SIGHTLINE_<UPPERCASE_NAME>`. See the [Action input table](terraform-pr-cost.md).

Standard process/tool variables include `PATH`, `HOME`, temporary-directory settings, the AWS SDK credential chain and Terraform/Go tool settings. Validation uses a minimal environment, explicitly excluding AWS and host tokens. Configure trusted mirrors and OS/network isolation; do not inject broad credentials into sandbox commands.

## Configuration that lives in the store, not environment

Local users, notification destinations and SMTP credentials and OpenCost connections are configured through their authenticated Admin/product pages. Do not invent environment variables for these. See the [Developer Guide](developer-guide.md) for setup and the [runbook](operations/runbook.md) for rotation.

## Floci runner and network isolation variables

`SIGHTLINE_EMULATOR_PORT` sets the port for `npm run test:aws-emulator` (default 9297); see [AWS emulator](aws-emulator.md).

`FLOCI_BIN` selects the native Floci executable (default floci-aws on PATH, then ~/.local/bin/floci-aws). The runner sets `FLOCI_SERVICES_IAM_ENFORCEMENT_ENABLED=true` and `FLOCI_STORAGE_MODE=memory` when it starts a new instance. `AWS_CONFIG_FILE` and `AWS_SHARED_CREDENTIALS_FILE` are /dev/null during tests. HTTP_PROXY/HTTPS_PROXY (and lowercase equivalents) point to a dead proxy; NO_PROXY/no_proxy permit loopback. These are test isolation settings, not production connection credentials. Never reuse a real AWS profile during emulator tests.
