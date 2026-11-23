# terraform-provider-sightline

Terraform provider for [Sightline](https://github.com/civilisedcoder/sightline-oss) FinOps-as-code. Manages **saved cost reports**, **virtual tags**, **budgets**, **dashboards**, **notification channels**, **notification routing rules**, **custom providers** and **unit metrics** through the public `/api/v1` write API (same surface as the MCP write tools).

## Resources

| Resource | API | Scopes |
|---|---|---|
| `sightline_report` | `/api/v1/reports` | `reports:read`, `reports:write` |
| `sightline_virtual_tag` | `/api/v1/virtual-tags` | `virtual-tags:read`, `virtual-tags:write` |
| `sightline_budget` | `/api/v1/budgets` | `budgets:read`, `budgets:write` |
| `sightline_dashboard` | `/api/v1/dashboards` | `dashboards:read`, `dashboards:write` |
| `sightline_notification_channel` | `/api/v1/notification-channels` | `notifications:read`, `notifications:write` |
| `sightline_notification_rule` | `/api/v1/notification-rules` | `notifications:read`, `notifications:write` |
| `sightline_custom_provider` | `/api/v1/custom-providers` | `custom-providers:read`, `custom-providers:write` |
| `sightline_unit_metric` | `/api/v1/unit-metrics` | `unit-metrics:read`, `unit-metrics:write` |

## Data sources

| Data source | API | Scope |
|---|---|---|
| `sightline_notification_channel` | `GET /api/v1/notification-channels` | `notifications:read` |

Looks up one existing channel by exact `name` and exports `id`, `kind`, `enabled` (never URLs or secrets). Prefer the resource when you need to create/manage the channel.

### Filter expressions (`sightline_report`, `sightline_budget`, `sightline_virtual_tag`)

These three resources accept Sightline's VQL-style [filter language](../docs/filter-language.md):

- `sightline_report.filter`: an optional expression combined with any `filter.<dim>=` in `params` by `AND`. Do not put `filter=` inside `params`; plan rejects it.
- `sightline_budget.scope`: `kind = "filter"`, `values = []`, `expression = "…"`.
- `sightline_virtual_tag.rules[].filter`: use instead of `conditions` (exactly one of the two). It must be a single `AND` group (no `OR`, no `vtags[...]`) of up to 10 conditions.

`terraform plan` checks each expression with `POST /api/v1/filters/validate`, which any valid API key can call. A syntax error fails the plan with the server's message and column. If Sightline can't be reached, plan only warns, and the apply still validates. Expressions are stored exactly as written, so there is no drift.

```hcl
resource "sightline_budget" "prod_compute" {
  name   = "Prod compute"
  amount = 900
  scope = {
    kind       = "filter"
    values     = []
    expression = "costs.service IN ('AmazonEC2', 'AmazonECS') AND tags.env = 'prod'"
  }
}
```

### `sightline_notification_channel` resource notes

- `kind`: `slack`, `teams`, `email`, or `webhook` (ForceNew).
- `url`, `signing_secret`, `smtp_password` are **write-only** + sensitive: accepted on create/update, never returned by the API, never stored in Terraform state. Omit on update to keep the sealed server-side value; set again to rotate.
- `email` block holds non-secret email settings (`transport`, `from`, `to`, optional `ses_region` / `smtp` host-port-user).
- Creating or changing a channel never sends a test message. Delete is refused while a routing rule or the weekly digest still references the channel.

### `sightline_notification_rule` notes

- `event`: `anomaly`, `budget.threshold`, `budget.forecast-over`, `budget.over`, `opportunity.high-value`, `iac.pr-opened`, `iac.pr-merged`, `iac.pr-closed`, `iac.saving-verified` (the weekly digest is configured in the UI).
- `channel_ids`: set of 1–25 existing channel ids; unknown ids fail the apply rather than being dropped.
- `min_amount` (optional) and `severities` (optional, anomaly rules only: `low` / `medium` / `high`).
- Creating or changing a rule never sends anything; matching events are delivered by the normal scheduler later.

### `sightline_custom_provider` notes

- `name` (required): 1–40 letters, digits, spaces or `. _ & + ( ) -`; unique (case-insensitive); `AWS` is reserved. Validated at plan time.
- `currency` (optional, default `USD`): upper-case ISO 4217. Sightline refuses to change it once any month holds imported data (clear those months first).
- `description` (optional, max 300): removing it clears it in Sightline.
- `imported_months` (computed): months that currently hold imported cost data.
- Terraform manages the provider only. Load cost data with FOCUS CSV imports: `curl -X POST "$SIGHTLINE_HOST/api/v1/custom-providers/<id>/imports" -H "Authorization: Bearer $SIGHTLINE_API_KEY" -H 'Content-Type: text/csv' --data-binary @costs.csv` (add `?dryRun=1` to preview), the `import_custom_provider_csv` MCP tool, or Admin → Custom providers.
- **Destroying the resource deletes the provider and all of its imported cost data.** Use `lifecycle { prevent_destroy = true }` if that matters.
- `terraform import sightline_custom_provider.datadog cp-xxxxxxxx` adopts a UI-created provider.

### `sightline_unit_metric` notes

- `name` (required, 1–100 chars), `unit` (required singular label such as `order`: 1–40 letters, digits, spaces or `_ . / -`) and `source` (`csv`, `api`, `cloudwatch`, `datadog` or `metronome`). Validated at plan time with the same rules as Sightline, so values are never trimmed or truncated server-side.
- `kind` (`count` default, or `revenue`) and `currency` (ISO 4217, required for `revenue`, refused for `count`). Sightline never converts between currencies.
- `source` may also be `datadog` (block `datadog { connection_id, query, rollup = "sum" }`; the query must not contain `.rollup(`) or `metronome` (block `metronome { connection_id, measure = "revenue" | "usage", billable_metric_id, customer_ids }`; `revenue` needs `kind = "revenue"`, `usage` needs `kind = "count"` and a billable metric UUID). `connection_id` (`mc-…`) is a metric connection created by an admin in the UI; its keys never enter Terraform state.
- `cloudwatch` (required when `source = "cloudwatch"`, refused otherwise): `region`, `namespace`, `metric_name`, `stat` (default `Sum`) and optional `dimensions` (`[{ name, value }]`, up to 30). Terraform never runs a sync; use **Sync from CloudWatch** in the UI (read-only `cloudwatch:GetMetricData` in the Sightline role).
- `scope` (optional; omit for all cost): `filters` is a map from cost dimension (`service`, `account`, `region`, `usage_type`, `resource_id`, `tag`, `vtag`, `provider`) to 1–50 unique values; `tag_key` is required for a `tag` filter and `vtag_id` (an existing virtual tag, e.g. `sightline_virtual_tag.team.id`) for a `vtag` filter. Sightline refuses to delete a virtual tag that a unit metric scope still uses.
- Updates are a full replace of the definition; stored daily values are kept. Push values with `curl -X POST "$SIGHTLINE_HOST/api/v1/unit-metrics/<id>/points?mode=merge" -H "Authorization: Bearer $SIGHTLINE_API_KEY" -H 'Content-Type: application/json' -d '{"points":[{"date":"2026-10-01","value":1200}]}'` (or `text/csv` `date,value` lines), the `put_unit_metric_points` MCP tool, or a CSV upload in the UI.
- **Destroying the resource deletes the metric, its daily values and any dashboard widgets showing it.**
- `terraform import sightline_unit_metric.orders um-xxxxxxxx` adopts a UI-created metric.

The provider never calls AWS, never opens IaC PRs, never Send-now, never sends notifications (including test sends), and never creates share links or exports PDF. Channel secrets are write-only. Schedule `channelIds` on reports are **not** managed (write-only on the API; never returned on read) — set schedules in the Sightline UI or a later provider version. Digest / rate-limit / dedupe stay admin-UI-only.

## Install (local / in-account)

Until listed on the Terraform Registry, build from this repo or install a GitHub Release into a local filesystem mirror. `dev_overrides` also works for day-to-day development:

```bash
cd terraform-provider-sightline
go build -o terraform-provider-sightline
mkdir -p ~/.terraform.d/plugins/registry.terraform.io/civilisedcoder/sightline/0.1.0/$(go env GOOS)_$(go env GOARCH)
cp terraform-provider-sightline ~/.terraform.d/plugins/registry.terraform.io/civilisedcoder/sightline/0.1.0/$(go env GOOS)_$(go env GOARCH)/
```

Or in `~/.terraformrc`:

```hcl
provider_installation {
  dev_overrides {
    "civilisedcoder/sightline" = "/absolute/path/to/terraform-provider-sightline"
  }
  direct {}
}
```

## Configure

```hcl
provider "sightline" {
  host    = "https://sightline.example.com" # or SIGHTLINE_HOST
  api_key = var.sightline_api_key           # or SIGHTLINE_API_KEY (sensitive)
}
```

Create an API key in **Admin → API keys** with `reports:write`, `virtual-tags:write`, `budgets:write`, `dashboards:write`, `notifications:write`, `custom-providers:write` and/or `unit-metrics:write` and the matching read scopes (normal refresh as well as import performs reads).

## Example

See [`examples/basic/main.tf`](examples/basic/main.tf).

## Develop

```bash
go test ./...
go build -o terraform-provider-sightline
```

## Releasing

Pushing a tag `terraform-provider-sightline/vX.Y.Z` (semver, optional prerelease suffix such as `v0.1.0-rc1`) runs a release workflow (`.github/workflows/release-terraform-provider.yml`) that is not yet published in this repository. That workflow uses [`.goreleaser.yml`](.goreleaser.yml) to publish a GitHub Release with the HashiCorp-standard assets:

- `terraform-provider-sightline_<version>_<os>_<arch>.zip` for the usual OS/arch matrix (darwin/linux/windows/freebsd × amd64/arm64/386/arm/s390x, minus the combinations HashiCorp's scaffolding ignores)
- `terraform-provider-sightline_<version>_manifest.json` (from [`terraform-registry-manifest.json`](terraform-registry-manifest.json), protocol `6.0` for terraform-plugin-framework)
- `terraform-provider-sightline_<version>_SHA256SUMS`
- `terraform-provider-sightline_<version>_SHA256SUMS.sig` **only when** the repository secrets `GPG_PRIVATE_KEY` and `PASSPHRASE` are set

No signing key is stored in git. If those secrets are missing the workflow still publishes an unsigned GitHub Release (useful for a filesystem mirror) and leaves a notice on the run. Signed checksums are required before the official Registry will accept a version.

```bash
git tag terraform-provider-sightline/v0.1.0
git push origin terraform-provider-sightline/v0.1.0
```

Install a released binary into a filesystem mirror (same layout `terraform init` expects):

```bash
VERSION=0.1.0
OS=$(go env GOOS)
ARCH=$(go env GOARCH)
# download terraform-provider-sightline_${VERSION}_${OS}_${ARCH}.zip from the GitHub Release
unzip "terraform-provider-sightline_${VERSION}_${OS}_${ARCH}.zip"
mkdir -p ~/.terraform.d/plugins/registry.terraform.io/civilisedcoder/sightline/${VERSION}/${OS}_${ARCH}
cp "terraform-provider-sightline_v${VERSION}" ~/.terraform.d/plugins/registry.terraform.io/civilisedcoder/sightline/${VERSION}/${OS}_${ARCH}/
```

### Listing on registry.terraform.io

This workflow does **not** publish to the Terraform Registry (and must not: that needs a HashiCorp account and a GPG public key the repo does not invent). Two more things also stand in the way, and both need a human:

1. **Signing key.** Create an RSA or DSA GPG key (the Registry rejects the default ECC type). Put the ASCII-armored private key and its passphrase in the GitHub Actions secrets `GPG_PRIVATE_KEY` and `PASSPHRASE`. Upload the matching public key at [registry.terraform.io](https://registry.terraform.io) → User Settings → Signing Keys (`gpg --armor --export`).
2. **Repository name.** The Registry only auto-detects public GitHub repositories named `terraform-provider-{NAME}`. This product lives in `civilisedcoder/sightline`, so releases from this monorepo are not listed automatically. Create a public `civilisedcoder/terraform-provider-sightline` repository, vendor or mirror this module there (with `.goreleaser.yml`, the manifest, and a `v*` tag workflow — unprefixed `vX.Y.Z` tags, as the Registry requires), then use Publish → Provider in the Registry UI.

Do not commit a private key, a HashiCorp token, or a passphrase.

## Limits (foundation)

- Reports, virtual tags, budgets, dashboards, notification channels, routing rules, custom providers and unit metrics.
- Custom provider cost data (CSV imports) and unit metric daily values are not managed by Terraform.
- GitHub Release machinery is in-repo; the provider is not yet listed on the Terraform Registry (see above). Until then, build from this repo or install a GitHub Release into a filesystem mirror / `dev_overrides`.
- Channel lookup data source remains for existing UI-created channels; otherwise use `terraform import` with the Sightline id.
- Report schedules are out of scope for this version. Provider updates use full report replacement without schedule channel IDs, so they can clear a UI-managed schedule. Avoid dual ownership of the same report.
