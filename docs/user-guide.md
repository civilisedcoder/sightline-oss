# Sightline User Guide

Sightline is an in-account FinOps platform for AWS, Kubernetes and AI spend. It ranks savings by monthly value, with evidence, confidence, risk and effort. Deterministic code calculates; an optional AI explains. This guide covers the shipped features of Sightline Community, not a promise that every AWS service or provider is supported.

## 1. Try it safely

Open http://localhost:3000. The first time, Sightline asks you to **set your admin password**; after that you sign in. Pages with a Demo data switch show a fictional organisation bundled with the app and make no AWS, billing or model calls.

![AWS overview on fictional sample data](../public/screenshots/aws-overview.webp)

Screenshots in this guide are real local production-build captures, not designs. They use sample data; account numbers are redacted. They are examples, not your savings.

## 2. Deploy in your own AWS account

You need Node.js 22+ for the app, a TLS reverse proxy and a durable store. Postgres 14+ is recommended for production; the default file store is suitable for one trial instance only. You also need permission to create the scanner IAM role. The role templates do **not** deploy the web application, a compute service, a database or a TLS endpoint. Provision that hosting yourself, then build and run Sightline there.

1. Obtain the Sightline source with repository access. From its root, run `npm ci`, `npm test`, then `npm run build`.
2. Configure `SIGHTLINE_API_SECRET` (at least 32 random characters), a separate `SIGHTLINE_SESSION_SECRET`, `SIGHTLINE_PUBLIC_URL` (your external HTTPS URL), and `SIGHTLINE_COOKIE_SECURE=true`.
3. Set `DATABASE_URL` and appropriate `SIGHTLINE_DB_SSL`. Migrations run automatically on first database use. Back up the database and encryption key together.
4. Configure encryption: prefer `SIGHTLINE_KMS_KEY_ID` and KMS permissions for the runtime. A base64 32-byte `SIGHTLINE_ENCRYPTION_KEY` works for ordinary stored settings. Production IaC connections specifically require KMS. Without either key, ordinary settings use a key derived from the API secret; avoid that fallback for production.
5. Deploy the scanner IAM role from `deploy/in-account/cloudformation/sightline-scanner.yaml` or `deploy/in-account/terraform`. Set its trusted principal to your own runtime/runner role. Review the policy before deploying. Give the app ambient temporary credentials for the scanner role; setting a role ARN alone does not attach or assume it in local credential mode.
6. Start with `npm start`, behind TLS. Sign in at `/login` with the local admin secret. Create named users before distributing access.
7. Use `/setup` to connect modules. Each module can be used independently.

Never paste secrets into source files, screenshots or tickets. Store runtime secrets in your own secret-management system. Hosting, storage, Cost Explorer requests, Athena queries, KMS, model calls and notification services can incur charges. The software's Community tier is free; running live services is not guaranteed to be free.

See the [operator runbook](operations/runbook.md), [environment reference](configuration.md) and [Developer Guide](developer-guide.md) for build, rotation and recovery procedures.

## 3. Connect AWS: roles, External ID and regions

Open **AWS → Setup** (`/aws/setup`). Choose in-account credentials or a role connection. In-account uses the app's ambient AWS credentials. A role connection assumes a customer read-only role with temporary STS credentials.

1. For an AssumeRole connection, generate the External ID in the wizard. Copy the full value once into the trust policy; later responses mask it to its last four characters. The role trusts your scanner principal, not arbitrary AWS principals.
2. Use `deploy/customer-role/sightline-read-only-role.yaml` for the connection role. Enter the resulting role ARN privately in Sightline, not in git. The trust must include the same External ID.
3. Choose explicit regions, or discover enabled regions. `all` means enabled/opted-in regions, not every region AWS has ever offered. The home region is used for STS and global checks.
4. Choose one account or an AWS Organization. Optionally narrow by account IDs, include/exclude lists or OUs.
5. Run the permission test, including Cost Explorer, then the first scan. Missing optional permissions produce notices; they are not evidence that the resource is safe or cheap.

Regions run with bounded concurrency (default four, maximum ten); org accounts default to three (maximum ten). Account and region failures are isolated and visible in scan history. Do not treat a partial scan as complete coverage. Security checks include root MFA, unused IAM keys, S3 Public Access Block and IAM Access Analyzer. These are selected posture checks, not a comprehensive security audit.

For an organization, enable org discovery on the management/delegated role and deploy `sightline-member-role.yaml` (or `terraform/member-role`) into members. It trusts the org scanner role with the same External ID. Sightline discovers active members, chains AssumeRole and records per-account results. See [Organizations setup](organizations.md) and [connection details](connect-setup.md).

## 4. Billing: CUR and Cost Explorer

Enable AWS Cost Explorer in the billing account. For richer resource and allocation queries, use **CUR 2.0 through Athena**. Deploy `deploy/in-account/cur` in the payer account (export setup in us-east-1); this creates the export bucket, Glue metadata/crawler and a guarded Athena workgroup. Wait for AWS to deliver the export and for Glue to discover the table. Paste database, table, workgroup and region into AWS Setup, then **Test CUR query**.

Sightline queries CUR when configured and otherwise uses Cost Explorer. The cost explorer labels its source and warnings. CUR permits resource-ID grouping and complex virtual tags that Cost Explorer cannot express. Query permissions include Athena query execution and writes to the restricted query-results prefix, not modifications to customer infrastructure. See [CUR setup](../deploy/in-account/cur/README.md).

Live list prices are usually USD. Set `SIGHTLINE_CURRENCY=GBP` for GBP fixture/display preferences where supported, but **do not relabel USD estimates as pounds**: live list-price savings remain labelled USD, and billed figures keep their source currency. There is no universal automatic FX conversion. The PR cost Action needs an explicit FX rate for GBP. Unknown prices remain Unknown, not invented savings.

## 5. Scan, investigate and prioritise

**AWS overview** shows the latest stored scan, potential savings, high-confidence savings and verified realised savings. **Run scan** is an explicit action. **Opportunities** ranks monthly savings and can filter account/region. Open an opportunity to see its resource, lookback, recommendation, cost basis, confidence, risk and effort. Treat estimated savings as candidates for review, not guaranteed bill reductions.

![AWS opportunities on sample data](../public/screenshots/aws-opportunities.webp)

Checks cover unattached EBS and old snapshots, unused Elastic IPs, idle NAT gateways and ALBs, EC2 idle/stopped/previous-generation/oversized instances, RDS idle/stopped/snapshots/storage/previous-generation/non-production Multi-AZ, ECS empty/overprovisioned/non-production Fargate opportunities, EKS empty/idle/extended-support/previous-generation groups, gp2-to-gp3 and never-expiring logs. Verified price coverage is limited; inspect the evidence and Unknown labels.

**Network flow cost** (`/aws/network`) splits data-transfer charges from your bill by VPC, subnet, ENI, resource and direction (inter-AZ, NAT, internet, cross-Region). It uses the VPC Flow Logs you already deliver to Athena, CloudWatch Logs or S3. An admin picks the source under **Flow log source** and deploys the opt-in read-only policy in `deploy/in-account/network-flow`. You get top talkers, flow-log coverage per VPC and priced opportunities: an S3/DynamoDB gateway endpoint for traffic going through a NAT, a NAT gateway per AZ, and inter-AZ chatter. Attribution never exceeds the bill, and whatever the flows don't explain is shown as unattributed. See [Network flow cost](network-flow-cost.md).

**Findings** keeps security and reliability issues separate from the savings economics. CSV exports include region and account; spreadsheet-formula-like values are neutralised. **Accounts** and **Scan history** show failures and coverage. A currently running scan can return 409 instead of starting a second overlapping run in the same process.

Optional **Explain** uses the model configured under LLM Settings. It sends a scrubbed summary of that opportunity, not raw evidence, tags, credentials or account IDs. The model's currency figures are checked against deterministic economics. With OpenAI/OpenRouter the scrubbed payload leaves your AWS account; Bedrock invokes your configured AWS model. No AI is required to use Sightline.

## 6. Cost explorer, anomalies, budgets and commitments

![Cost explorer using built-in fixture CUR rows](../public/screenshots/cost-explorer.webp)

**Cost explorer** (`/aws/costs`): choose dates, metric, one or two grouping dimensions and filters. Dimensions include service, account, region, usage type, resource ID, tags, virtual tags and provider, plus the AI spend dimensions AI model, developer, team, app and usage source (vendor AI spend needs Sightline Enterprise). For anything the dropdowns can't express (OR, NOT, LIKE patterns, untagged), type a **filter expression** such as `costs.service IN ('AmazonEC2') AND NOT tags.env = 'prod'`. See [Filter language](filter-language.md). The same expression can scope a report, a budget (scope **Filter expression**) or a virtual tag rule. Export CSV or save the view as a report. Resource-ID analysis needs CUR. Metrics include unblended, net unblended, amortized and net amortized. If your CUR lacks net-discount columns, use amortized instead of net amortized.

**Ask Sightline** (plain-English cost questions) is available in Sightline Enterprise.

**Anomalies** (`/aws/anomalies`): tune baseline days, z-score, percentage increase and minimum daily impact. A flag must pass all thresholds. Weekly seasonality can be automatic, forced weekly or disabled. Top anomalies show likely drivers; AWS Cost Anomaly Detection results appear alongside when available. No AWS anomaly monitor is created for you.

**Budgets** (`/aws/budgets`): create a monthly Sightline budget, choose scope and warning threshold. Statuses are OK, warn, forecast-over or over. Forecast uses the last seven complete days' average and tops up partial today; it differs from the saved-report forecast. Existing AWS Budgets are displayed read-only. Total, module and account budgets stay AWS-only after a custom-provider import. Provider budgets explicitly select providers (including AI vendors such as OpenAI); service, region, tag and virtual-tag budgets can span imported providers. **AI spend** budgets cover all reconciled LLM spend, or one AI model, developer, team, app or usage source. The **LLM module** budget counts Bedrock from the AWS bill plus all AI vendor spend, each dollar once.

**Commitments** (`/aws/commitments`): review RI/Savings Plans coverage, utilisation and purchase recommendations by term and payment option. Recommendations include upfront and recurring costs and break-even assumptions. Sightline is **recommend-only**: it never buys commitments.

Demo data switches on these views use fixtures. Real refreshes can incur billing API/query charges.

## 7. Allocation, showback and unit costs

**Virtual tags** (`/aws/virtual-tags`) define ordered rules, without writing AWS tags. The first matching rule wins. Conditions within a rule are AND; values inside a condition are OR. Match account, service, region, usage type, resource ID, existing tag, provider or an AI spend dimension (AI model, developer, team, app, usage source) with exact inclusion, exclusion or a glob. Preview before saving. The default is `(unallocated)`. Backfill applies rules to all history; disable it to choose an effective date (older lines show `(before rules)`). Cost Explorer supports only two inputs and no resource-ID rules; complex rules return a 422 hint to use CUR.

**Showback** (`/aws/showback`) maps a virtual tag to teams and shared pools. Split shared cost evenly, proportionally to direct cost or with fixed percentages totalling 100. Integer-cent allocation reconciles exactly; unassigned values remain visible. Export CSV for internal chargeback review.

**Unit costs** (`/aws/unit-costs`) divide scoped spend by a business metric such as requests or orders. Upload `date,value` CSV, send daily points through the session/admin-secret API, or read a CloudWatch metric. Choose day/week/month. Missing or zero units are excluded and listed, not silently treated as low unit cost. Unit metrics and their daily values can also be managed with scoped API keys (`unit-metrics:read` / `unit-metrics:write`), the MCP tools or the Terraform `sightline_unit_metric` resource; CloudWatch sync stays in the UI. Deleting a metric also removes it from dashboards, and a virtual tag can't be deleted while a unit metric's cost scope uses it.

**Gross margin** (revenue against allocated cost) and Datadog or Metronome metric imports are available in Sightline Enterprise.

## 8. Reports, forecasting, dashboards and PDF

![Sample report with forecast and note](../public/screenshots/report-forecast.webp)

1. In Cost explorer, choose a view and **Save as report**. Name it and select last N days, month to date, last month or fixed dates.
2. Open **Reports** (`/aws/reports`). Put related reports in folders (up to three levels). Folders organise; they do not grant permissions.
3. Enable month-end forecasting for a range that includes today. The model uses the last 14 complete days, with weekday adjustment after 28 days of history, and an 80% statistical range. It is a projection for the current month only, not a guaranteed outcome or per-series forecast. The calculation is displayed with the result.
4. Editors can add dated notes (280 characters, at most 100 per report). Chart markers, note lists, PDFs and scheduled sends carry the relevant notes.
5. Add a weekly or monthly schedule to configured notification channels. The daily digest cron job delivers due reports. Or use the confirmed **Send now** action. Email gets a PDF by default; Slack/Teams/webhook get text and a link. PDF failure or an attachment above 8 MB does not stop the email. Set `attachPdf: false` to omit it.
6. **Dashboards** combine saved reports, unit-cost charts and showback tables (up to 24 widgets). Viewers can download report/dashboard PDFs.
7. An admin can create a dashboard share link (1–90 days, default 30). It is a frozen snapshot, accessible without login to anyone holding the URL. Notes are hidden unless included. Review for sensitive content before sharing. Refresh updates the snapshot; revoke disables the token. Opening it never issues a cost query.

See [exports and sharing](exports-and-sharing.md). API keys cannot download PDFs, create share links or Send now. Public writes can configure report schedules, which the later digest job can deliver; only grant write scopes to trusted automation.

## 9. AI Spend and LLM provider usage

**LLM → AI spend** (`/llm`) uses a dedicated read-only Bedrock billing/metrics role, or reuses the AWS connection. AWS module setup is not required. Cost Explorer is the billed source of truth; CloudWatch provides model calls/tokens. Inspect reconciliation and unpriced usage, then try deterministic model-swap, routing, caching and batch scenarios. Quality/routing assumptions need your evaluation before changing a production model.

![AI spend on fictional sample data](../public/screenshots/ai-spend.webp)

**Bedrock request attribution** is optional and off by default. Turn on invocation logging in your AWS account, set `SIGHTLINE_BEDROCK_INVOCATION_LOGS=auto` or explicit regional S3 locations, and grant read access to that bucket prefix via the optional role-template input. Sightline reads only metadata/token counts, discards prompt/response text, reconciles splits to billed cost, and keeps uncovered cost as unattributed. `requestMetadata` supplies team/feature/customer fields; IAM principal attribution is available. SSE-KMS log buckets need narrowly scoped decrypt permission added separately. [Full setup and coverage limits](bedrock-invocation-logs.md).

Other AI vendors (provider usage APIs, Kong and Cloudflare AI Gateway, OpenTelemetry ingest), cross-source reconciliation and vendor AI spend in cost views are available in Sightline Enterprise.

The explainer configuration and the usage-source credentials are separate. Connecting a provider for cost visibility does not authorise model invocation by the explainer.

## 10. Kubernetes

Configure clusters at `/kubernetes/clusters`. Sightline reads an OpenCost endpoint; it never takes a kubeconfig or Kubernetes API write role. Install OpenCost with the supplied Helm values and NetworkPolicy in `deploy/kubernetes/opencost`. Use an auth proxy and `SIGHTLINE_OPENCOST_TOKEN` if needed.

**Allocation** groups namespace/workload/labels/controller/cluster and either shows idle/shared costs separately or apportions them by direct cost. Virtual tags/showback can map Kubernetes labels to teams. **Reconcile** compares OpenCost to billed EC2/EBS tagged with the node cluster tag; activate that cost allocation tag. EKS control-plane charges are separate. **Rightsizing** recommends CPU/memory requests from observed usage plus headroom; fewer days/no peak lower confidence. Node savings materialise only if capacity is removed by the autoscaler. Always check workload reliability before reducing requests. Each Kubernetes view supports fixture demo data.

## 11. Import custom-provider bills

**Providers** (`/providers`) accepts FOCUS 1.x CSV for services such as observability or data warehouses. Create the provider, upload its bill, inspect row errors and monthly before/after totals, then confirm. Validation completes before anything is stored; importing a month replaces that provider's existing month instead of double-counting it. CSV is a manual import. Native SaaS cost connectors (Datadog, Snowflake, MongoDB Atlas, Databricks, Confluent Cloud, Redis Cloud, New Relic) are available in Sightline Enterprise.

Imported cost participates in cost explorer, reports, dashboards, anomalies, selected budgets and virtual tags. Currencies are not converted. Rows in currencies other than the combined view's currency are excluded with a warning. Reconcile each import to the original bill before relying on a combined total. Choose the provider name/currency when creating the provider; `ProviderName`/`PublisherName` columns do not choose it. CSV requires `ChargePeriodStart` and `BilledCost`; optional `BillingCurrency` must match the provider. `ChargePeriodEnd` spreads multi-day costs evenly, `EffectiveCost` supplies amortized cost, and service/account/region/resource/JSON tags provide dimensions. See the import page's sample and validation feedback.

## 12. IaC agent: review-only savings PRs

> Available in Sightline Enterprise, hosted or self-hosted through [SignalCost](https://signalcost.com).

## 13. Access, permissions and authentication

| Role | Everyday capabilities |
|---|---|
| Viewer | Read dashboards, results, reports and configuration views allowed by the route table; PDF downloads |
| Editor | Viewer capabilities plus scans, explanations, budgets, allocation/report edits |
| Admin | Configuration, connections, users, MFA resets, API keys and share links |

The route/method table in `src/lib/auth/rbac.ts` is authoritative; unmapped operations require admin. The legacy API secret acts as admin but is not a public scoped key.

**First run:** on a fresh install, open the app and **set your admin password** (email + password, at least 12 characters). This creates the first admin and signs you in. The screen closes as soon as an admin exists; later visits go to the sign-in page.

**Local users:** Admin → Users creates named email/password accounts. Temporary passwords must be changed at first login under Your account. Passwords need at least 12 characters and must not contain the email. Five failed attempts lock the email for 15 minutes. Role changes, disable/reset revoke that user's sessions.

**MFA:** Your account → Two-factor authentication. Enrol an authenticator, confirm a code and store the ten single-use recovery codes offline; they are displayed once. Codes cannot be replayed. `SIGHTLINE_REQUIRE_MFA=1` requires enrolment for local users. An admin can reset a lost factor; this signs the user out. The bootstrap API-secret login is not a named MFA account: keep it in your secret manager and use named users day to day.

**SSO (OIDC and SAML)** is available in Sightline Enterprise.

**API keys:** Admin → API keys shows the plaintext only once, with granular read/write scopes and optional 1–365 day expiry. Revoke immediately if exposed. See [API authentication and examples](api-reference.md). A write key can change configuration, not AWS resources.

## 14. Notifications, scheduler and audit

Admin → Notifications configures email (SMTP/SES), Slack incoming webhooks, Teams workflow webhooks or signed generic HTTPS webhooks. Test only a destination you own or have permission to contact. Rules route anomalies, budgets, new high-value opportunities and IaC lifecycle events. Dedupe and per-channel rate limits prevent repeated alerts. SES sending requires an explicit runtime `ses:SendEmail` grant; scanner templates do not supply it.

Deploy `deploy/in-account/scheduler` or use external cron. The signed `/api/cron/run` endpoint has separate credentials: `SIGHTLINE_CRON_SECRET` is not the API secret. Jobs include scan, alerts, digest and all. Digest handles due reports and savings verification. Review Admin → Schedule for last runs and failures. Schedules/period calculations in the app use UTC, not each browser's local time.

Admin → Audit provides a hash-chained append-only history of logins, denials, changes and sends. IaC has its own audit trail, with hashes and validation/gate decisions rather than source or tokens. Verify the chains as part of operations. Hash chains detect tampering; an audit store is not a substitute for secure backups.

## 15. FAQ and troubleshooting

| Symptom | What to do |
|---|---|
| Login redirects or 503 | Check the API secret, TLS proxy, cookie Secure setting and public URL. The public `/docs` pages must not require login. |
| Scan says fixture/sample | It is not a live-account result. Check credentials/AssumeRole and mode before using figures. |
| 409, no account connected | Complete the module connection. An overlapping scan may also return 409. |
| Partial/failed regions | Open Scan history, inspect missing IAM permissions/SCPs and enabled regions. Do not silently ignore gaps. |
| CUR table not found | Wait for export/crawler, confirm database/table/region/workgroup and permissions; use Cost Explorer meanwhile. |
| 422 virtual tag query | Cost Explorer cannot handle those inputs; use CUR or simplify rules. |
| Unknown savings | The resource, region, price or utilisation cannot be priced safely. Do not substitute a guessed figure. |
| USD where you expected £ | Keep the actual currency. Live USD list prices are not converted by changing a label. |
| Report not delivered | Ensure digest cron runs daily, schedule is due in UTC, channels are enabled, dedupe/rate limits and send audit checked. |
| PDF missing in email | Text email can succeed when PDF generation fails or exceeds 8 MB. Check send/audit details. |
| Share URL no longer works | It expired or was revoked. Ask an admin to create a new approved snapshot link. |
| IaC proposal blocked | Read the exact failed gate. Check age, mapping, price, opt-in, protection, KMS, tool availability and PR caps. Never weaken a security gate to make it pass. |
| Cannot decrypt settings | Restore the correct encryption key or re-enter secrets; follow dual-key rotation in the runbook. |
| Public API 401/403/429 | Check slk_ key, expiry/revocation, exact scopes and Retry-After. Session cookies/API secret do not authenticate v1. |

**What is not shipped?** Azure/GCP scanning, arbitrary IaC edits, commitment purchases, native SaaS billing connectors (Sightline Enterprise), a Terraform Registry listing (GitHub Release machinery is shipped) and universal FX conversion are not part of this feature set. Floci and fixture tests do not prove real billing behaviour. Perform your own controlled end-to-end acceptance test before production rollout.

**Delete or leave:** revoke share URLs and credentials at their origins, stop schedulers, back up if required, then remove the app, data, roles and optional CUR/scheduler stacks according to your retention policy. IAM role deletion alone does not delete Postgres, app files or retained S3 buckets. Follow AWS retention/deletion settings and your organisation's policy.

## 16. Mobile example

![AWS overview on a 390px mobile viewport, sample data](../public/screenshots/aws-overview-mobile.webp)
