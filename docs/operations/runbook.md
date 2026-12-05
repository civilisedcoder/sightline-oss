# Sightline operator runbook

For people who run a self-hosted Sightline: deploy, upgrade, backup and restore, key rotation, the self-hosted git host list, and incident response. Everything here uses the app's own settings and the templates in `deploy/`. Sightline itself only reads AWS (scanner roles are read-only) and never merges, approves or applies infrastructure changes.

## 1. Deploy

**Requirements.** Node.js 22+, a TLS-terminating proxy in front of the app, and Postgres 14+ for anything beyond a single trial instance. File storage (`.data/`) is for a single instance only: it doesn't share state or rate limits across instances.

1. Build: `npm ci && npm run build`.
2. Set the environment (see the [reference](#7-environment-reference)). The minimum is:
   - `SIGHTLINE_API_SECRET`: at least 32 random characters. Used for the local admin login and API access, and to sign sessions unless `SIGHTLINE_SESSION_SECRET` is set.
   - `SIGHTLINE_SESSION_SECRET`: a separate session-signing secret, so the API secret can be rotated without signing everyone out.
   - `SIGHTLINE_KMS_KEY_ID` (recommended) or `SIGHTLINE_ENCRYPTION_KEY` (base64 of 32 random bytes). These encrypt stored secrets. Without either, secrets are encrypted with a key derived from the API secret, and rotating the API secret then makes them unreadable; set `SIGHTLINE_ENCRYPTION_KEY` first (the derived key stays readable while the API secret is unchanged), re-save, then rotate.
   - `DATABASE_URL` (plus `SIGHTLINE_DB_SSL`) for Postgres. Migrations in `db/migrations/` run automatically the first time each instance touches the database, and each one is recorded once in `schema_migrations`.
   - `SIGHTLINE_PUBLIC_URL`: the external https URL, used for links. Set `SIGHTLINE_COOKIE_SECURE=true` behind TLS (the automatic default follows HTTPS requests).
3. Start: `npm start` (or `next start -p <port>`). Product pages and session APIs need login. Public routes are `/` (redirects: signed in → `/app`, no admin yet → `/setup/admin`, else `/login`), `/setup/admin` (first-run admin password; closes once an admin exists), `/docs` and the API explorer, static screenshots, `/login` and auth callbacks. `/api/cron/run` checks its signed token; `/api/v1/*` and `/api/mcp` check scoped API keys except public `/api/v1/openapi.json`. `/share/<token>` and its PDF check an expiring snapshot token.
4. AWS access, read-only:
   - Single account: `deploy/in-account/cloudformation/sightline-scanner.yaml` or `deploy/in-account/terraform`.
   - Organisations: also `sightline-member-role.yaml` (see `docs/organizations.md`).
   - Optional: CUR via `deploy/in-account/cur`, and the Bedrock read-only role in `deploy/llm-bedrock-role`.
5. Scheduler: `deploy/in-account/scheduler` (EventBridge Scheduler → Lambda, CFN or TF), or cron with `scripts/cron-token.mjs`. It needs `SIGHTLINE_CRON_SECRET` (≥ 32 characters, different from the API secret). Jobs: `scan`, `alerts`, `digest` and `iac` (hourly PR-state refresh).
6. Sign-in: create named users in **Admin → Users** and turn on MFA (`SIGHTLINE_REQUIRE_MFA=1`). Keep the API secret for recovery only.
7. Smoke test: log in, open `/aws`, run a scan from **Setup**, check **Admin → Schedule** and **Admin → Audit log**.

## 2. Upgrade

Step-by-step commands for Compose, Helm and plain Kubernetes, rollback and moving to Enterprise are in [Upgrading Sightline](../upgrading.md). **About** (sidebar) shows the running version and whether a newer one is out.

1. Read the release notes (their **Upgrading** section) for new migrations (`db/migrations/NNN_*.sql`) and new environment variables.
2. Back up first (section 3).
3. Deploy the new build to one instance. Its first database call applies pending migrations in order, and migrations are additive. Then roll the other instances. Old instances keep working against the new schema while the rollout runs.
4. Check: `npm test` passes on the release tag, the app starts, **Admin → Schedule** shows the last runs, and the audit log chain verifies (**Admin → Audit log**).
5. Rollback: redeploy the previous build. Migrations are not reversed. They only add tables and columns, so an older build ignores them. If a migration itself failed, restore the backup (section 3).

## 3. Backup and restore

| Store | What | Back up |
| --- | --- | --- |
| Postgres (`DATABASE_URL`) | scans, platform config, audit log, IaC changes, rate-limit windows | `pg_dump --format=custom` at least daily; keep 30 days. `rate_limits` can be excluded (`--exclude-table-data=rate_limits`). |
| File store | `.data/` (scans) and `.data/platform/` (config, `audit.jsonl`) | snapshot the directory while the app is stopped, or from a filesystem snapshot |
| Secrets | environment / secret manager | back up the secret manager entries, **not** copies in tickets or chat |

The encryption key is part of the backup: stored values are only readable with the same `SIGHTLINE_KMS_KEY_ID` (the key must still be enabled) or `SIGHTLINE_ENCRYPTION_KEY`.

**Restore:** stop the app, `pg_restore --clean --if-exists -d <db> <dump>` (or put back `.data/`), start one instance, and check that the audit chain verifies and the connections in **Admin → IaC** still say "connected". Then start the rest.

**Test restores** quarterly into a scratch database.

## 4. Key rotation

Rotate on a schedule (90 days suggested) and immediately after any suspected exposure. Every rotation is a config change, so record it in your change log.

| Secret | How | Effect |
| --- | --- | --- |
| `SIGHTLINE_API_SECRET` | Set the new value and restart. | The local admin login and secret-bearer API calls use the new value. Sessions survive only if `SIGHTLINE_SESSION_SECRET` is set separately. If secrets were encrypted with the derived key (no KMS key and no encryption key), set `SIGHTLINE_ENCRYPTION_KEY` and re-save the secrets **before** rotating. |
| `SIGHTLINE_SESSION_SECRET` | Set the new value and restart. | Everyone is signed out. |
| `SIGHTLINE_CRON_SECRET` | Update the SSM SecureString the scheduler Lambda reads (and the cron host), then the app. | Tokens are single-use and short-lived, so at most one scheduled run fails during the swap. |
| `SIGHTLINE_KMS_KEY_ID` | Same key: turn on KMS automatic rotation (nothing else to do). **Different key:** set the new id, put the old id in `SIGHTLINE_KMS_KEY_ID_PREVIOUS`, restart. | Old values are read with the old key and new values use the new one. Re-save each stored secret (LLM keys, connections, webhook URLs, External ID; some are rewritten automatically on read), then remove the previous id and disable the old key. |
| `SIGHTLINE_ENCRYPTION_KEY` | Set the new key, put the old one in `SIGHTLINE_ENCRYPTION_KEY_PREVIOUS`, restart. Moving from the derived key needs no previous entry: it is tried automatically while the API secret is unchanged. | Same as KMS: dual-key reads, single-key writes. Remove the previous key once the secrets are re-saved. |
| Public API keys | **Admin → API keys**: create the new key, move the clients, then revoke the old one. | Revocation is immediate, and keys can have a 1-365 day expiry. |
| IaC host credentials (GitHub App key, GitLab and Bitbucket tokens) | Create the new credential at the host and replace it in **Admin → IaC connections**, then revoke the old one at the host. | Sightline holds only the sealed value. |
| Webhook signing secrets and SMTP credentials | Re-enter them in **Admin → Notifications**. | The receivers must accept the new signing secret. |

## 5. Self-hosted git host list

The self-hosted git host list is used by the IaC agent, which is available in Sightline Enterprise.

Other egress your network policy may need to allow:
- AWS APIs in the scanned regions (STS, Cost Explorer, CloudWatch, EC2, and so on).
- The LLM provider you configured (api.openai.com, openrouter.ai, api.anthropic.com, Bedrock), if any.
- The Slack, Teams and webhook URLs, SMTP or SES that you configure.
- OpenCost endpoints.

## 6. Incident response

**Severity guide.** Use SEV1 for a suspected credential or data exposure, or an unexpected PR or write to a customer repo. Use SEV2 when scans or notifications are down for more than a day. Use SEV3 for anything else.

1. **Contain**
   - **Credentials:**
     - Revoke the affected API keys in **Admin → API keys**.
     - Rotate the affected secrets (section 4).
     - Revoke the host credentials at the git host.
   - **Users:** disable them in **Admin → Users**.
   - **Access lockout:** if nobody can sign in, set `SIGHTLINE_BREAK_GLASS=1` and restart to re-enable the local admin login. Remove it afterwards.
   - **Scheduler:** disable it in AWS by setting the `ScheduleState` parameter / `schedule_state` variable to `DISABLED`.
2. **Investigate**
   - **Admin → Audit log:** this is hash-chained and append-only. A broken chain means someone tampered with the store itself.
   - AWS CloudTrail for the scanner role (it should show only read calls).
3. **Recover**
   - Restore data from backup if needed (section 3).
   - Unpause the agent only after rotating the credentials.
4. **Review**
   - Write a timeline from the audit log.
   - Record what was rotated.
   - Add a test or gate for the cause.

**Common faults.**

| Symptom | Check |
| --- | --- |
| 503 "Auth not configured" | `SIGHTLINE_API_SECRET` missing or shorter than 32 characters |
| Scheduler 401/503 | `SIGHTLINE_CRON_SECRET` mismatch between the Lambda's SSM parameter and the app, or clock skew over 5 minutes |
| "Secret can't be decrypted" | encryption key changed or the KMS key disabled. Restore the key, or re-enter the secret |
| IaC "not an allowed self-hosted git host" | host missing from `SIGHTLINE_IAC_SELF_HOSTED_HOSTS` (section 5) |
| 429 on `/api/v1/*` | the key is over 120 requests a minute (shared across instances on Postgres) |
| Migrations fail at start | DB user lacks CREATE. Grant it or apply `db/migrations/*.sql` by hand in order |

## 7. Environment reference

For the full per-variable defaults, CI/provider settings and test-only controls, see [configuration.md](../configuration.md). `SIGHTLINE_ACCOUNT` is not read at runtime; `SIGHTLINE_SCOPE` is a registry descriptor only (choose scope in setup/request). `SIGHTLINE_BRANCH_PREFIX` is a fixed code constant (`sightline/`), not an env switch.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL`, `SIGHTLINE_DB_SSL`, `SIGHTLINE_DB_RETAIN_RUNS`, `SIGHTLINE_MIGRATIONS_DIR`, `SIGHTLINE_TENANT_ID` | Postgres connection, TLS, scan retention, migrations directory, tenant id |
| `SIGHTLINE_PLATFORM_STORE`, `SIGHTLINE_SCAN_RUN_STORE`, `SIGHTLINE_LLM_STORE` | `memory` for tests; default is Postgres or files |
| `SIGHTLINE_API_SECRET`, `SIGHTLINE_SESSION_SECRET`, `SIGHTLINE_SESSION_TTL_HOURS`, `SIGHTLINE_COOKIE_SECURE`, `SIGHTLINE_BREAK_GLASS`, `SIGHTLINE_REQUIRE_MFA` | Login, sessions, break-glass, MFA |
| `SIGHTLINE_OIDC_PROVIDER`, `SIGHTLINE_OIDC_ISSUER`, `SIGHTLINE_OIDC_CLIENT_ID`, `SIGHTLINE_OIDC_CLIENT_SECRET`, `SIGHTLINE_OIDC_GROUPS_CLAIM`, `SIGHTLINE_PUBLIC_URL` | Sightline Enterprise SSO (OIDC); `SIGHTLINE_PUBLIC_URL` also sets the base URL for links |
| `SIGHTLINE_LICENSE_KEY`, `SIGHTLINE_LICENSE_FILE` | Enterprise licence key (or a path to it); unset runs the AGPL core with enterprise features off |
| `SIGHTLINE_KMS_KEY_ID`, `SIGHTLINE_KMS_REGION`, `SIGHTLINE_ENCRYPTION_KEY`, `SIGHTLINE_IAC_ALLOW_LOCAL_SEAL` | Encryption at rest (local seal is for dev/demo only) |
| `SIGHTLINE_ENCRYPTION_KEY_PREVIOUS`, `SIGHTLINE_KMS_KEY_ID_PREVIOUS` | Read-only previous keys (comma-separated) during a rotation |
| `SIGHTLINE_CRON_SECRET`, `SIGHTLINE_URL` | Scheduler token secret; `SIGHTLINE_URL` is the app URL the scheduler Lambda and cron examples call |
| `SIGHTLINE_PRICING_SYNC`, `SIGHTLINE_PRICING_SYNC_CRON`, `SIGHTLINE_PRICING_SYNC_INTERVAL_HOURS`, `SIGHTLINE_PRICING_REGIONS`, `SIGHTLINE_PRICING_BEDROCK_REGIONS`, `SIGHTLINE_PRICING_AWS_BASE_URL`, `SIGHTLINE_PRICING_FEED_URL`, `SIGHTLINE_PRICING_MAX_CHANGED_PCT`, `SIGHTLINE_PRICING_CHANGE_THRESHOLD_PCT`, `SIGHTLINE_PRICING_MAX_MISSING_PCT` | Weekly list-price refresh: mode (`on`/`external`/`off`), schedule, regions, Price List mirror, LLM price feed, guard limits ([pricing-data.md](../pricing-data.md)) |
| `SIGHTLINE_PRICING_FEED_KEY` | Not read by the app: the maintainers' CI secret that signs the price feed; operators never set it ([pricing-data.md](../pricing-data.md)) |
| `SIGHTLINE_UPDATE_CHECK`, `SIGHTLINE_UPDATE_URL`, `SIGHTLINE_UPDATE_CHECK_INTERVAL_HOURS` | Weekly release check (`off` to disable; Enterprise release feed URL) ([upgrading.md](../upgrading.md)) |
| `SIGHTLINE_BACKGROUND_JOBS` | `off` stops the in-process scheduler (price sync and release check); use the cron endpoint instead |
| `SIGHTLINE_IMAGE`, `SIGHTLINE_BUILD_SHA`, `SIGHTLINE_BUILD_DATE`, `SIGHTLINE_BAKED_BUILD_SHA`, `SIGHTLINE_BAKED_BUILD_DATE` | Compose image to run; commit and build time shown on the About page (Docker build args; the `BAKED` names are set by the build, not by operators) |
| `SIGHTLINE_SCANNER_ROLE_ARN`, `SIGHTLINE_SCANNER_PRINCIPAL_ARN`, `SIGHTLINE_MEMBER_ROLE_NAME`, `SIGHTLINE_REGIONS`, `SIGHTLINE_REGION_CONCURRENCY`, `SIGHTLINE_ACCOUNT_CONCURRENCY`, `SIGHTLINE_CFN_TEMPLATE_URL`, `SIGHTLINE_EC2_IDLE_LOOKBACK_HOURS`, `SIGHTLINE_CURRENCY`, `SIGHTLINE_COMMITMENTS` | AWS scanning |
| `SIGHTLINE_CUR_DATABASE`, `SIGHTLINE_CUR_TABLE`, `SIGHTLINE_CUR_WORKGROUP`, `SIGHTLINE_CUR_REGION` | CUR 2.0 via Athena |
| `SIGHTLINE_AI_SOURCES`, `SIGHTLINE_AI_LOOKBACK_DAYS`, `SIGHTLINE_AI_ATTRIBUTION_TAGS` | AI-spend collectors |
| `SIGHTLINE_BEDROCK_INVOCATION_LOGS`, `SIGHTLINE_BEDROCK_LOG_METADATA_KEYS`, `SIGHTLINE_BEDROCK_LOG_MAX_OBJECTS`, `SIGHTLINE_BEDROCK_LOG_MAX_OBJECT_MB` | Bedrock invocation-log enrichment (opt-in, [bedrock-invocation-logs.md](../bedrock-invocation-logs.md)) |
| `SIGHTLINE_FLOW_LOGS_SOURCE`, `SIGHTLINE_FLOW_LOGS_REGION`, `SIGHTLINE_FLOW_LOGS_DATABASE`, `SIGHTLINE_FLOW_LOGS_TABLE`, `SIGHTLINE_FLOW_LOGS_WORKGROUP`, `SIGHTLINE_FLOW_LOGS_PARTITION`, `SIGHTLINE_FLOW_LOGS_LOG_GROUPS`, `SIGHTLINE_FLOW_LOGS_BUCKET`, `SIGHTLINE_FLOW_LOGS_PREFIX`, `SIGHTLINE_FLOW_LOGS_HIVE` | Network flow cost source when not set in the AWS setup (opt-in, read-only policy in `deploy/in-account/network-flow`, [network-flow-cost.md](../network-flow-cost.md)) |
| `SIGHTLINE_LLM_PROVIDER`, `SIGHTLINE_LLM_MODEL`, `SIGHTLINE_LLM_API_KEY`, `SIGHTLINE_LLM_BASE_URL`, `SIGHTLINE_LLM_REGION`, `SIGHTLINE_LLM_TIMEOUT_MS`, `SIGHTLINE_LLM_MAX_RETRIES`, `SIGHTLINE_LLM_HTTP_REFERER`, `SIGHTLINE_LLM_APP_TITLE`, `SIGHTLINE_LLM_CFN_TEMPLATE_URL`, `SIGHTLINE_IAC_SPECIALIST` | LLM explainer and the IaC specialist |
| `SIGHTLINE_OPENCOST_TOKEN` | OpenCost auth-proxy token |
| `SIGHTLINE_IAC_SELF_HOSTED_HOSTS` | IaC git hosts; branch prefix is fixed to `sightline/`, not configurable |
| `SIGHTLINE_TERRAFORM_BIN`, `SIGHTLINE_TFLINT_BIN`, `SIGHTLINE_TF_CLI_CONFIG_FILE`, `SIGHTLINE_TF_PLUGIN_CACHE_DIR`, `SIGHTLINE_CFN_LINT_BIN`, `SIGHTLINE_CFN_GUARD_BIN`, `SIGHTLINE_HELM_BIN`, `SIGHTLINE_KUSTOMIZE_BIN`, `SIGHTLINE_KUBECONFORM_BIN`, `SIGHTLINE_KUBECONFORM_SCHEMA_DIR` | Sandbox tool paths |
| `SIGHTLINE_BITBUCKET_TOKEN`, `SIGHTLINE_PLAN_JSON`, `SIGHTLINE_CURRENCY`, `SIGHTLINE_FX_RATE`, `SIGHTLINE_AWS_REGION`, `SIGHTLINE_FAIL_ON_INCREASE`, `SIGHTLINE_COMMENT`, `SIGHTLINE_TITLE` | Terraform PR cost step in the customer's CI, not the app (`docs/terraform-pr-cost.md`). Each input can also be a `--flag`. The Bitbucket token is a repository access token used only to post the cost comment |
| `SIGHTLINE_E2E_TERRAFORM`, `SIGHTLINE_E2E_TF_MIRROR`, `SIGHTLINE_REAL_GUARD` | Opt-in tests with real tools |
| `SIGHTLINE_AWS_ENDPOINT`, `SIGHTLINE_AWS_ENDPOINT_ALLOW_PROD`, `SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS` | Testing only: point every AWS client at a local emulator such as Floci. Off by default, loopback hosts only unless the host is listed in `SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS` (single DNS label, `host.docker.internal`, `*.svc.cluster.local`, or an RFC1918 IP). Refused when `NODE_ENV=production` unless `SIGHTLINE_AWS_ENDPOINT_ALLOW_PROD=1`. Never set in a real production deployment |
| `SIGHTLINE_FLOCI`, `SIGHTLINE_FLOCI_SEED`, `SIGHTLINE_TF_MIRROR` | `npm run test:floci` (see docs/testing/floci.md) |

## Rehearsal

`PGURL=postgres://user@host:port ./scripts/rehearse-runbook.sh` runs migration from empty, backup and restore, and an encryption-key rotation against a scratch Postgres.
