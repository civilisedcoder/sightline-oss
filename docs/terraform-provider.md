# Terraform provider (FinOps-as-code)

Sightline ships an in-repo Terraform provider that manages **saved cost reports**, **virtual tags**, **budgets**, **dashboards**, **notification channels**, **notification routing rules**, **custom providers** and **unit metrics** through the same public write API as the MCP tools (scopes `reports:write` / `virtual-tags:write` / `budgets:write` / `dashboards:write` / `notifications:write` / `custom-providers:write` / `unit-metrics:write`, plus the matching read scopes).

Code: [`terraform-provider-sightline/`](../terraform-provider-sightline/). Quick start and schema notes live in that README; a worked example is in [`terraform-provider-sightline/examples/basic/main.tf`](../terraform-provider-sightline/examples/basic/main.tf).

## What it does

| Resource | Purpose |
|---|---|
| `sightline_report` | Create / update / delete a saved cost explorer report (name, params, optional filter expression, range, chart, folder, forecast) |
| `sightline_virtual_tag` | Create / update / delete a virtual tag and its ordered rules |
| `sightline_budget` | Create / update / delete a Sightline budget (name, amount, alert_percent, scope) |
| `sightline_dashboard` | Create / update / delete a dashboard (name, widgets referencing reports / unit-cost metrics / showback policies) |
| `sightline_notification_channel` | Create / update / delete a notification channel (`slack` / `teams` / `email` / `webhook`). `url`, `signing_secret` and `smtp_password` are write-only (never in state or API responses) |
| `sightline_notification_rule` | Create / update / delete a notification routing rule (event, channel_ids, optional min_amount, anomaly severities) |
| `sightline_custom_provider` | Create / update / delete a custom (non-AWS) cost provider (name, currency, optional description; computed `imported_months`). Cost data is loaded with FOCUS CSV imports via the API/UI, not Terraform. **Destroy deletes the provider and all its imported data.** Currency can't change once data is imported |
| `sightline_unit_metric` | Create / update / delete a unit-cost metric (name, unit, `kind` `count` / `revenue` with `currency`, source `csv` / `api` / `cloudwatch` (`datadog` / `metronome` need Sightline Enterprise), the matching source block and cost `scope`; Datadog/Metronome blocks reference a metric connection id created in the UI, never a key). Daily values are pushed with `POST /api/v1/unit-metrics/<id>/points` (JSON or CSV), not Terraform; Terraform never triggers a CloudWatch sync. **Destroy deletes the metric, its daily values and any dashboard widgets showing it.** |

Filters can also be written in the [filter language](filter-language.md): `sightline_report.filter`, `sightline_budget.scope` with `kind = "filter"` and `expression`, and `sightline_virtual_tag.rules[].filter` (instead of `conditions`). `terraform plan` validates each expression through `POST /api/v1/filters/validate` and fails with the server's message and column.

```hcl
resource "sightline_budget" "payments_ai" {
  name   = "Payments AI spend"
  amount = 2000
  scope = {
    kind   = "ai_team"
    values = ["payments"]
  }
}
```

| Data source | Purpose |
|---|---|
| `sightline_notification_channel` | Look up an existing channel's id / kind / enabled by exact name (`notifications:read`). Never returns URLs or secrets |

Configure with `host` + `api_key`, or `SIGHTLINE_HOST` / `SIGHTLINE_API_KEY`. The provider never calls AWS, never opens IaC PRs, never Send-now, never sends (or test-sends) notifications, and never creates share links or exports PDF. Channel secrets are write-only.

## What it does not do (yet)

- Weekly digest, rate limit and dedupe window (admin-UI-only)
- Unit metric daily values: Terraform manages the definition only; push values with `POST /api/v1/unit-metrics/<id>/points` (or the `put_unit_metric_points` MCP tool / CSV upload / CloudWatch sync in the UI)
- Custom provider cost data: Terraform manages the provider only; load CSVs with `POST /api/v1/custom-providers/<id>/imports` (or the `import_custom_provider_csv` MCP tool / Admin → Custom providers)
- Report schedules (`channelIds` are write-only on the API and never returned on read). A provider report update replaces editable fields without a schedule and can clear a UI-managed schedule; avoid dual ownership
- Official Terraform Registry listing. Release machinery is in-repo: tag `terraform-provider-sightline/vX.Y.Z` publishes a GitHub Release (signed when `GPG_PRIVATE_KEY` / `PASSPHRASE` secrets are set; unsigned otherwise). Listing on registry.terraform.io still needs a HashiCorp account, a GPG public key uploaded there, and a public GitHub repository named `terraform-provider-sightline` — see the provider README
- Applying or merging anything in customer IaC repos (out of scope for this provider entirely)
- Dashboard share-link create/refresh/revoke or PDF export (session/admin-only)

## Build and test

```bash
cd terraform-provider-sightline
go test ./...
go build -o terraform-provider-sightline
```

From the repo root: `npm run test:terraform-provider`.

## Releasing

Tag `terraform-provider-sightline/vX.Y.Z` and push it. GitHub Actions runs GoReleaser from `terraform-provider-sightline/` (config: `.goreleaser.yml`, manifest: `terraform-registry-manifest.json`, workflow: `.github/workflows/release-terraform-provider.yml`) and publishes the HashiCorp-standard zip / SHA256SUMS / manifest assets on a GitHub Release.

The workflow never reads a signing key from the repo. Signed checksums (needed for the official Registry) are produced only when `GPG_PRIVATE_KEY` and `PASSPHRASE` are configured as repository secrets. Without them the release is still published, unsigned, so a tag never depends on inventing credentials.

This monorepo cannot itself be listed on registry.terraform.io: the Registry only auto-detects public repositories named `terraform-provider-{NAME}`. The remaining listing steps (HashiCorp account, upload the GPG public key, a dedicated public `terraform-provider-sightline` repo, Publish → Provider) are documented in the provider README and are intentionally left to a human. No HashiCorp account, GPG key or registry token is created or stored here.
