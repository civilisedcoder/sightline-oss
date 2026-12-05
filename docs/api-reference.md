# Public API reference

> **OpenAPI 3.1:** every deployment serves its description at `/api/v1/openapi.json` (no key needed) and an interactive Swagger UI explorer at `/docs/api/explorer`. The Community contract is checked in as [`docs/openapi.json`](openapi.json) (regenerate with `npm run openapi`); a contract test calls the real handlers with the documented examples and validates every response against it, so it cannot drift. Generate a client with any OpenAPI 3.1 generator, for example `npx @openapitools/openapi-generator-cli generate -i docs/openapi.json -g typescript-fetch -o sightline-client`.

## Authentication and keys

Admin → API keys creates a named `slk_<id>_<secret>` key. Choose explicit scopes and optional expiry (1–365 days); maximum 50 active keys. Copy plaintext once to a secret store. Only SHA-256 is saved. Revoke immediately on exposure; create a replacement to rotate. Public endpoints accept **only** `Authorization: Bearer <slk_ key>`, not browser cookies, `x-sightline-secret` or the bootstrap API secret.

```sh
# Example base URL only. Provide the real key from your secret manager.
export SIGHTLINE_HOST=https://sightline.example.com
curl --fail-with-body "$SIGHTLINE_HOST/api/v1/me" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

Read and write scopes are independent: a write key does not implicitly grant reads. There is no wildcard/admin scope. Use matching read+write scopes for the Terraform provider. A key cannot access the app's session APIs, launch live scans, propose IaC PRs, publish shares, download PDFs or Send now. Report schedule configuration is writable; the digest job can later deliver a due report to configured channels.

## Rate limits and errors

Each key has a fixed 120-request/minute window, shared across REST and MCP. On Postgres it is shared across app instances; memory/file implementations count per process. A 429 has `Retry-After: 60`. Respect it and use bounded backoff; do not create extra keys just to evade limits.

| Status | Meaning and client action |
|---|---|
| 200 | Read/update/delete success; deletes return `{"ok":true}` |
| 201 | Resource created |
| 400 | Invalid query, ID, JSON or configuration; inspect `error` and fix input |
| 401 | Missing, malformed, unknown, expired or revoked key; WWW-Authenticate is Bearer |
| 403 | Valid key without exact required scope |
| 404 | Missing resource |
| 429 | Per-key rate limit; wait Retry-After seconds |
| 500 | Unexpected server failure; opaque error label, inspect operator logs without exposing secrets |

Errors are JSON with `error` and sometimes `detail`. Successful v1 data responses set Cache-Control: no-store. The public OpenAPI metadata does not expose customer data. Invalid path IDs are 400; valid-but-missing IDs are 404. No pagination cursor: list limits truncate; `total` on opportunities/IaC denotes matched rows before limit.

## Request and response shapes

Identifiers use `^[a-z0-9][a-z0-9-]{0,40}$`. POST creates a server-generated ID; PUT is a **full replacement of editable fields**, not a patch. API writes validate with the same parsers as the UI and record the calling key in audit. Never send an arbitrary GET response back as a PUT without rebuilding the desired body.

### Reports

Body: required `name` and `range`; optional query-string `params`, `description`, `chart` (`stacked` default or `table`), `folder`, `forecast`, `schedule`. Name is truncated to 120 and description to 500 characters. Range: `{"kind":"last-days","days":30}` (1–400), `month-to-date`, `last-month`, or `{"kind":"fixed","start":"YYYY-MM-DD","end":"YYYY-MM-DD"}` (end exclusive). Forecast requires a range including today and refuses last-month.

`params` accepts `groupBy`, `groupBy2`, `metric`, `tagKey`, `vtag`, `limit`, `filter.<dimension>`. It is validated as a cost query; dates/demo/format are removed. Supported grouping dimensions: service, account, region, usage_type, resource_id, tag, vtag, provider. Example `groupBy=service&metric=amortized&filter.provider=AWS`. Use the cost explorer to construct a tested query.

Folder: up to three slash-separated levels, 80 total characters; no empty levels. Notes/annotations are not in the public write surface. Deleting a report removes its notes and report widgets from dashboards.

Schedule: `{"frequency":"weekly","weekday":1,"channelIds":["<existing-channel-id>"],"attachPdf":true}` or monthly with `dayOfMonth` 1–28. Weekday is ISO 1=Monday to 7=Sunday. At least one known channel is required; omission/null/false removes the schedule. Omitted folder/forecast/description/schedule fields reset on PUT. Read/list responses **never include channelIds**, only schedule frequency/day/attachPdf. Return wrappers are `{"reports":[...]}` and `{"report":{...}}`.

### Virtual tags

Body: required `key` (1–64 permitted letters/digits/spaces and `_ . : / -`) and ordered `rules`; optional `description`, `defaultValue` (default `(unallocated)`), `backfill` (default true), `effectiveFrom` for non-backfill. Up to 200 rules, ten conditions per rule, 50 values per condition. Rule: `{"value":"team-a","conditions":[{"dim":"service","op":"in","values":["AmazonEC2"]}]}`. Optional rule IDs are retained if valid.

Condition dimensions: account, service, region, usage_type, resource_id, tag. For tag add `tagKey`. Operators: `in`, `not_in`, `glob` (`*` and `?`, case-sensitive). First matching rule wins; conditions AND, values OR. Backfill false defaults effectiveFrom to today if omitted. Updating replaces the rules, not appends them. Delete is refused with 400 while an allocation policy uses the tag. Return wrappers: `{"virtualTags":[...]}`, `{"virtualTag":{...}}`.

### Budgets

Body: `name` (1–80 allowed characters), `amount` (positive monthly figure up to 1e9, rounded to cents), optional `alertPercent` (default 80, range 1–200), `scope` (default total). Scope: `{"kind":"total","values":[]}` or module/service/account/region/tag/vtag/provider with 1–50 selected values. module accepts aws/llm; account requires 12-digit IDs; tag needs tagKey; vtag needs vtagId. Currency comes from cost data; it is not an editable budget field.

Budget read/write is configuration only, never a live CE evaluation or AWS budget mutation. Total/module/account scopes remain AWS-only; provider explicitly selects providers, while service/region/tag/vtag can span imports. A public vtag budget write validates the ID shape, not whether a selected tag currently exists; ensure it exists before evaluation. Return wrappers: `{"budgets":[...]}`, `{"budget":{...}}`.

### Dashboards

Body: required `name` (truncated to 120) and `widgets` (array, 0–24). Each widget is one of `{"kind":"report","reportId":"<id>"}`, `{"kind":"unit-cost","metricId":"<id>"}` or `{"kind":"showback","policyId":"<id>"}`. Unknown kinds or missing/unknown refs are rejected (same parser as the UI). Deleting a dashboard also revokes any share links attached to it as cleanup; there are **no** public endpoints to create, refresh or revoke share links, and no PDF export via API keys. Return wrappers: `{"dashboards":[...]}`, `{"dashboard":{...}}` (id, name, widgets, updatedAt only).

### Notification rules and channels

Rules body: `event` (one of `anomaly`, `budget.threshold`, `budget.forecast-over`, `budget.over`, `opportunity.high-value`, `iac.pr-opened`, `iac.pr-merged`, `iac.pr-closed`, `iac.saving-verified`), `channelIds` (array of 1–25 **existing** channel ids; unknown ids are rejected, duplicates collapsed), optional `minAmount` (0–1e9; compared with the event amount) and optional `severities` (anomaly rules only; `low`/`medium`/`high`, omit for all). Ids are server-assigned UUIDs; a body `id` is ignored. At most 50 rules. PUT replaces the rule. Return wrappers: `{"rules":[...]}`, `{"rule":{"id","event","channelIds","minAmount"|null,"severities":[]}}`.

`GET /api/v1/notification-channels` returns channels without webhook URLs, signing secrets or SMTP passwords (email non-secret fields are included when `kind` is `email`). `POST`/`PUT`/`DELETE` on `/api/v1/notification-channels` (and `/[id]`) manage channels with `notifications:write`; secrets are write-only (omit on update to keep the sealed value). Delete is refused while a routing rule or the weekly digest still references the channel. The weekly digest, rate limit and dedupe window stay Admin → Notifications only. Channel and rule writes never send a message (no test sends); matching events are delivered later by the normal scheduler. Audited as `config.notifications`.

### Custom providers

Body: `name` (1–40 letters, digits, spaces or `. _ & + ( ) -`; unique, case-insensitive; `AWS` is reserved), `currency` (ISO 4217, default `USD`; can't change once any month has imported data — clear the months first) and optional `description` (max 300; `""` clears it). PUT keeps omitted fields. At most 20 providers. Ids look like `cp-xxxxxxxx`. Return wrappers: `{"providers":[...]}`, `{"provider":{"id","name","currency","description"|null,"createdAt","updatedAt","months":{"YYYY-MM":{"lines","billed","effective","importId","importedAt"}}}}`. Delete removes the provider and all its imported data (`{"ok":true,"monthsCleared":n}`). Audited as `config.custom-providers`.

Imports: `POST /api/v1/custom-providers/<id>/imports` takes the FOCUS 1.x CSV as the raw `text/csv` body (10 MB max; same parser as the Admin upload). `?dryRun=1` returns `{"dryRun":true,"preview","changes"}` without storing; `?spread=0` books multi-day charges on their start day. The whole file is validated first: any error stores nothing and returns 422 with `errors` (up to 25 `Line N: …` messages). An import replaces the provider's data for every month in the file and leaves other months alone; a byte-identical re-import returns `outcome: "unchanged"`. `GET …/imports` lists the last 50 imports; `DELETE …/imports?month=YYYY-MM` clears one month. Import records omit the uploader identity. Audited as `custom.import`. Terraform manages the provider only, not its data.

### Unit metrics

Body: `name` (1–100 characters), `unit` (singular label, 1–40 letters, digits, spaces or `_ . / -`, e.g. `order`), `source` (`csv`, `api` or `cloudwatch`), `cloudwatch` (required for `source: "cloudwatch"`, ignored otherwise: `region`, `namespace`, `metricName`, `dimensions` `[{name,value}]` up to 30, `stat` one of `Sum` (default), `Average`, `Maximum`, `Minimum`, `SampleCount`) and optional `scope` (`filters` keyed by `service`, `account`, `region`, `usage_type`, `resource_id`, `tag`, `vtag` or `provider`, each up to 50 values; `tagKey` required for a `tag` filter; `vtagId` required for a `vtag` filter and must be an existing virtual tag). Over-long values are rejected rather than truncated. POST and PUT are full writes (PUT keeps the id and the stored daily values). At most 50 metrics; ids look like `um-xxxxxxxx` and are assigned by the server. Return wrappers: `{"metrics":[...]}`, `{"metric":{"id","name","unit","source","cloudwatch"|null,"scope":{"filters","tagKey"|null,"vtagId"|null},"updatedAt","points":{"count","firstDate"|null,"lastDate"|null}}}`; the editor identity is not returned. Delete removes the metric, its daily values and any dashboard widgets that showed it (`{"ok":true}`). A virtual tag can't be deleted while a unit metric's cost scope uses it. Audited as `config.unit-metrics`.

Daily values: `POST /api/v1/unit-metrics/<id>/points` takes JSON `{"points":[{"date":"YYYY-MM-DD","value":n}]}` or `text/csv` `date,value` lines (header optional; comma, semicolon or tab; quoted thousands separators allowed); 1 MB and 5,000 points per request. Duplicate dates in one upload are summed. `?mode=merge` (default) overwrites matching dates and keeps the rest; `?mode=replace` keeps only the uploaded points. The newest 5,000 days are kept. Any invalid row stores nothing (400 naming the line or point). Returns `{"received","stored"}`. `GET …/points` returns `{"points":[{"date","value"}]}` oldest first; `DELETE …/points` clears them. Audited as `unit.points`. The CloudWatch sync (`/api/unit-metrics/<id>/sync`) calls AWS and stays session-only. Terraform manages the definition only, not the values.

### LLM usage and reconciliation

> Available in Sightline Enterprise, hosted or self-hosted through [SignalCost](https://signalcost.com).

### Ask Sightline

> Available in Sightline Enterprise, hosted or self-hosted through [SignalCost](https://signalcost.com).

### Scans, opportunities and IaC changes

Latest scan wraps `scan` (or null before the first scan), containing timestamp, mode/account/scope/regions, counts and aggregate potential saving. Opportunities return timestamp, total and an allowlist of economics/resource/summary/status fields; evidence and validation blobs are not exposed. Use each opportunity's currency: minMonthlySaving is applied to stored numeric values without FX conversion, **not a universal USD conversion**. The OpenAPI parameter description has been corrected accordingly. Realised status overlays are applied.

Network flow cost is a session endpoint, not a public `/api/v1` operation. `GET /api/aws/network-flow?days=1..31` (viewer; `refresh=1` bypasses the 6-hour cache, `demo=1` returns fixture data) returns `{ window, currency, source, totals, directions, byVpc, bySubnet, byResource, byEni, topTalkers, coverage, billOutsideVpc, opportunities, warnings }`. It returns 409 with `notConfigured: true` until a flow log source is set (`PUT /api/setup/aws` with `{"networkFlow": {...}}`, admin). See [Network flow cost](network-flow-cost.md).

IaC changes return total and changes with state, PR URL/number, draft/batch, predicted saving and verification status; no code or credentials. The state filter is exact; examples depend on actual stored changes. These endpoints do not refresh scans or call git hosts.

## Public operations and curl examples

The section below is generated from `V1_OPERATIONS` in the OpenAPI source. Regenerate with `npx tsx scripts/generate-api-reference.ts`. Individual examples show a safe template; POST/PUT/DELETE **mutate Sightline configuration** when you execute them. Replace IDs deliberately. No request below has been sent to a real service as part of writing this guide.

<!-- GENERATED-API -->

### Scopes

- `scans:read`
- `opportunities:read`
- `iac:read`
- `reports:read`
- `reports:write`
- `virtual-tags:read`
- `virtual-tags:write`
- `budgets:read`
- `budgets:write`
- `dashboards:read`
- `dashboards:write`
- `notifications:read`
- `notifications:write`
- `custom-providers:read`
- `custom-providers:write`
- `unit-metrics:read`
- `unit-metrics:write`
- `llm-usage:read`
- `costs:read`

### GET /api/v1/openapi.json

Public OpenAPI 3.1 metadata, no key required.

```sh
curl --fail-with-body "$SIGHTLINE_HOST/api/v1/openapi.json"
```

### GET /api/v1/me

The calling key's name, scopes and expiry. Scope: `any valid key`. Success: 200.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/me" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/version

The running Sightline version (package version, git commit and build date when the image recorded them), edition (community or enterprise) and licence, whether a newer release is published for this edition (from the cached weekly update check; never sends anything about this install), and the list-price version calculations use (a synced AWS Price List version or the prices bundled with this build). Any valid key. Scope: `any valid key`. Success: 200.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/version" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### POST /api/v1/filters/validate

Validate a Sightline filter expression sent as JSON (VQL-compatible: costs.provider / account_id / service / region / resource_id / usage_type, tags.<key> or tags.name + tags.value, ai.model / developer / team / app / source, vtags['<id>']; =, !=, IN, NOT IN, LIKE, NOT LIKE, IS [NOT] NULL, AND, OR, NOT, parentheses). Body {"filter": "..."}. 200 returns the canonical form; 400 returns error, position, line and column. Any valid key; reads nothing. The same expressions are accepted as report `filter`, budget scope {kind: "filter", expression}, virtual tag rule `filter`, and the cost explorer `filter=` query parameter. See docs/filter-language.md. Scope: `any valid key`. Success: 200.

```sh
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/v1/filters/validate" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"filter":"costs.provider = \u0027aws\u0027 AND (costs.service IN (\u0027AmazonEC2\u0027, \u0027AmazonRDS\u0027) OR tags.team LIKE \u0027pay%\u0027)"}'
```

### GET /api/v1/filters/validate

Validate a Sightline filter expression passed as ?filter= (URL-encoded). Same response as the POST form. Scope: `any valid key`. Success: 200.

- `filter`: The filter expression, e.g. costs.service = 'AmazonEC2' AND tags.env IS NOT NULL. Schema: `{"type":"string","maxLength":4000}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/filters/validate?filter=costs.service%20%3D%20'AmazonEC2'%20AND%20tags.env%20IS%20NOT%20NULL" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### POST /api/v1/ask

Ask Sightline: answer a natural-language FinOps question from deterministic data. Body {"question": "...", "demo"?: boolean}. The deployment's configured LLM (if any) only plans read-only tool calls (cost_query, ai_spend, top_opportunities, budget_status, anomalies) that Sightline validates and runs; every number in `answer` comes from `results` (others are removed and listed in `figureCheck`). Without an LLM, a built-in parser handles common questions (`mode: rules`). Tools follow the key's scopes: ai_spend also needs llm-usage:read, top_opportunities opportunities:read, budget_status budgets:read. Returns the plan, executed queries, tables and explorer links. Read-only; audited; 20 questions a minute per key. See docs/ask-sightline.md. Scope: `costs:read`. Success: 200. **Sightline Enterprise** (Ask Sightline).

```sh
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/v1/ask" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"question":"What did we spend last month by service, compared with the month before?"}'
```

### GET /api/v1/scans/latest

The latest scan summary. Scope: `scans:read`. Success: 200.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/scans/latest" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/opportunities

Savings opportunities from the latest scan. Scope: `opportunities:read`. Success: 200.

- `limit`: Maximum rows to return. Schema: `{"type":"integer","minimum":1,"maximum":500}`.
- `minMonthlySaving`: Only rows saving at least this much a month in their stored currency; no FX conversion. Schema: `{"type":"number","minimum":0}`.
- `status`: Opportunity status filter. Schema: `{"type":"string"}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/opportunities" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/iac/changes

IaC changes and their pull request state. Scope: `iac:read`. Success: 200. **Sightline Enterprise** (IaC agent).

- `limit`: Maximum rows to return. Schema: `{"type":"integer","minimum":1,"maximum":500}`.
- `state`: Change state filter, e.g. open, merged, closed. Schema: `{"type":"string"}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/iac/changes" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/reports

Saved reports (schedule frequency only; channel IDs are never returned). Scope: `reports:read`. Success: 200.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/reports" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### POST /api/v1/reports

Create a saved cost explorer report. Scope: `reports:write`. Success: 201.

```sh
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/v1/reports" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Service spend","params":"groupBy=service&metric=amortized","filter":"costs.provider = \u0027aws\u0027 AND tags.env != \u0027dev\u0027","range":{"kind":"month-to-date"},"chart":"stacked","folder":"Finance","forecast":true}'
```

### GET /api/v1/reports/<id>

One saved report. Scope: `reports:read`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/reports/rep-example" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### PUT /api/v1/reports/<id>

Update a saved report (full replace of editable fields). Scope: `reports:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X PUT "$SIGHTLINE_HOST/api/v1/reports/rep-example" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Service spend","params":"groupBy=service&metric=amortized","filter":"costs.provider = \u0027aws\u0027 AND tags.env != \u0027dev\u0027","range":{"kind":"month-to-date"},"chart":"stacked","folder":"Finance","forecast":true}'
```

### DELETE /api/v1/reports/<id>

Delete a saved report (and its annotations / dashboard widgets). Scope: `reports:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X DELETE "$SIGHTLINE_HOST/api/v1/reports/rep-example" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/virtual-tags

Virtual tags and their ordered rules. Scope: `virtual-tags:read`. Success: 200.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/virtual-tags" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### POST /api/v1/virtual-tags

Create a virtual tag. Scope: `virtual-tags:write`. Success: 201.

```sh
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/v1/virtual-tags" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"key":"Team","defaultValue":"(unallocated)","backfill":true,"rules":[{"value":"Compute","conditions":[{"dim":"service","op":"in","values":["AmazonEC2"]}]}]}'
```

### GET /api/v1/virtual-tags/<id>

One virtual tag. Scope: `virtual-tags:read`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/virtual-tags/vt-example" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### PUT /api/v1/virtual-tags/<id>

Update a virtual tag. Scope: `virtual-tags:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X PUT "$SIGHTLINE_HOST/api/v1/virtual-tags/vt-example" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"key":"Team","defaultValue":"(unallocated)","backfill":true,"rules":[{"value":"Compute","conditions":[{"dim":"service","op":"in","values":["AmazonEC2"]}]}]}'
```

### DELETE /api/v1/virtual-tags/<id>

Delete a virtual tag (refused if an allocation policy still uses it). Scope: `virtual-tags:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X DELETE "$SIGHTLINE_HOST/api/v1/virtual-tags/vt-example" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/budgets

Sightline budgets (config only; no live Cost Explorer evaluation). Scope: `budgets:read`. Success: 200.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/budgets" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### POST /api/v1/budgets

Create a Sightline budget. Scope: `budgets:write`. Success: 201.

```sh
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/v1/budgets" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"AWS monthly","amount":1000,"alertPercent":80,"scope":{"kind":"total","values":[]}}'
```

### GET /api/v1/budgets/<id>

One Sightline budget. Scope: `budgets:read`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/budgets/b-example" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### PUT /api/v1/budgets/<id>

Update a Sightline budget (full replace of editable fields). Scope: `budgets:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X PUT "$SIGHTLINE_HOST/api/v1/budgets/b-example" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"AWS monthly","amount":1000,"alertPercent":80,"scope":{"kind":"total","values":[]}}'
```

### DELETE /api/v1/budgets/<id>

Delete a Sightline budget. Scope: `budgets:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X DELETE "$SIGHTLINE_HOST/api/v1/budgets/b-example" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/dashboards

Dashboards (widgets only; no share links or PDF). Scope: `dashboards:read`. Success: 200.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/dashboards" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### POST /api/v1/dashboards

Create a dashboard. Scope: `dashboards:write`. Success: 201.

```sh
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/v1/dashboards" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"FinOps overview","widgets":[{"kind":"report","reportId":"rep-example"}]}'
```

### GET /api/v1/dashboards/<id>

One dashboard. Scope: `dashboards:read`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/dashboards/dash-example" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### PUT /api/v1/dashboards/<id>

Update a dashboard (full replace of editable fields). Scope: `dashboards:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X PUT "$SIGHTLINE_HOST/api/v1/dashboards/dash-example" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"FinOps overview","widgets":[{"kind":"report","reportId":"rep-example"}]}'
```

### DELETE /api/v1/dashboards/<id>

Delete a dashboard (and revoke its share links). Scope: `dashboards:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X DELETE "$SIGHTLINE_HOST/api/v1/dashboards/dash-example" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/notification-channels

Notification channels (no URLs, signing secrets or SMTP passwords; email non-secret fields included). Scope: `notifications:read`. Success: 200.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/notification-channels" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### POST /api/v1/notification-channels

Create a notification channel (secrets write-only; never sends). Scope: `notifications:write`. Success: 201.

```sh
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/v1/notification-channels" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"FinOps webhook","kind":"webhook","enabled":true,"url":"https://hooks.example.com/sightline","signingSecret":"change-me-at-least-16-chars"}'
```

### GET /api/v1/notification-channels/<id>

One notification channel (no secrets). Scope: `notifications:read`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/notification-channels/00000000-0000-4000-8000-0000000000aa" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### PUT /api/v1/notification-channels/<id>

Update a notification channel (omitted secrets keep stored values; never sends). Scope: `notifications:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X PUT "$SIGHTLINE_HOST/api/v1/notification-channels/00000000-0000-4000-8000-0000000000aa" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"FinOps webhook","kind":"webhook","enabled":true,"url":"https://hooks.example.com/sightline","signingSecret":"change-me-at-least-16-chars"}'
```

### DELETE /api/v1/notification-channels/<id>

Delete a notification channel (refused while rules/digest still reference it). Scope: `notifications:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X DELETE "$SIGHTLINE_HOST/api/v1/notification-channels/00000000-0000-4000-8000-0000000000aa" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/notification-rules

Notification routing rules (event → channel ids). Scope: `notifications:read`. Success: 200.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/notification-rules" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### POST /api/v1/notification-rules

Create a notification routing rule (existing channel ids only; never sends). Scope: `notifications:write`. Success: 201.

```sh
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/v1/notification-rules" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"event":"anomaly","channelIds":["00000000-0000-4000-8000-000000000001"],"minAmount":50,"severities":["medium","high"]}'
```

### GET /api/v1/notification-rules/<id>

One notification routing rule. Scope: `notifications:read`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/notification-rules/00000000-0000-4000-8000-0000000000aa" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### PUT /api/v1/notification-rules/<id>

Update a notification routing rule (full replace). Scope: `notifications:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X PUT "$SIGHTLINE_HOST/api/v1/notification-rules/00000000-0000-4000-8000-0000000000aa" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"event":"anomaly","channelIds":["00000000-0000-4000-8000-000000000001"],"minAmount":50,"severities":["medium","high"]}'
```

### DELETE /api/v1/notification-rules/<id>

Delete a notification routing rule (channels untouched). Scope: `notifications:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X DELETE "$SIGHTLINE_HOST/api/v1/notification-rules/00000000-0000-4000-8000-0000000000aa" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/custom-providers

Custom (non-AWS) cost providers with per-month import totals. Scope: `custom-providers:read`. Success: 200.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/custom-providers" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### POST /api/v1/custom-providers

Create a custom provider ({ name, currency, description? }; max 20). Scope: `custom-providers:write`. Success: 201.

```sh
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/v1/custom-providers" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Datadog","currency":"USD","description":"Monthly FOCUS export"}'
```

### GET /api/v1/custom-providers/<id>

One custom provider. Scope: `custom-providers:read`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/custom-providers/cp-a1b2c3d4" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### PUT /api/v1/custom-providers/<id>

Update a custom provider (omitted fields kept; currency locked once data is imported). Scope: `custom-providers:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X PUT "$SIGHTLINE_HOST/api/v1/custom-providers/cp-a1b2c3d4" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Datadog","currency":"USD","description":"Monthly FOCUS export"}'
```

### DELETE /api/v1/custom-providers/<id>

Delete a custom provider and all of its imported cost data. Scope: `custom-providers:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X DELETE "$SIGHTLINE_HOST/api/v1/custom-providers/cp-a1b2c3d4" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/saas-connections

Native SaaS cost connections (Datadog, Snowflake, MongoDB Atlas, Databricks, Confluent Cloud, Redis Cloud, New Relic): settings, billed-via and last sync status. Keys are never returned (Snowflake shows its public key fingerprint, Atlas, Databricks, Confluent, Redis Cloud and New Relic the last 4 characters of their keys; New Relic also shows its edition, data option and any rates you set); connections are created by admins in the app. Scope: `custom-providers:read`. Success: 200. **Sightline Enterprise** (SaaS cost connectors).

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/saas-connections" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/saas-connections/<id>/workloads

Snowflake / Databricks workload cost for one month (per-query attribution): cost by user, warehouse and query tag (Snowflake) or user, warehouse, job, notebook and query source (Databricks); attributed, idle, other and unattributed warehouse cost; and the costliest query groups (Snowflake parameterized query hash with its costliest query id, Databricks statement id) from the last sync. Query text is never stored. Read-only; reads stored data only. Scope: `custom-providers:read`. Success: 200. **Sightline Enterprise** (SaaS cost connectors).

- `id`: SaaS connection id. Schema: `{"type":"string","pattern":"^sc-[a-z0-9]{10}$"}`.
- `month`: Month (YYYY-MM); defaults to the current month. Schema: `{"type":"string","pattern":"^\\d{4}-\\d{2}$"}`.
- `limit`: Rows per ranking (default 10). Schema: `{"type":"integer","minimum":1,"maximum":50}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/saas-connections/rep-example/workloads" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/saas-connections/<id>/cost-by-tag

Datadog cost by tag for one month (Cost Attribution, opt-in on the connection): the billed cost of closed months split by the connection's Datadog tag keys (for example team or service), top values per key and per product family, and tagged / untagged / other / pending / unmatched / unattributed totals. Pieces always add up to the billed figure. Read-only; reads stored data only. Scope: `custom-providers:read`. Success: 200. **Sightline Enterprise** (SaaS cost connectors).

- `id`: SaaS connection id (a Datadog connection). Schema: `{"type":"string","pattern":"^sc-[a-z0-9]{10}$"}`.
- `month`: Month (YYYY-MM); defaults to the current month. Schema: `{"type":"string","pattern":"^\\d{4}-\\d{2}$"}`.
- `limit`: Values per tag key (default 10). Schema: `{"type":"integer","minimum":1,"maximum":50}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/saas-connections/rep-example/cost-by-tag" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/custom-providers/<id>/imports

A custom provider's last 50 CSV imports, newest first. Scope: `custom-providers:read`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/custom-providers/cp-a1b2c3d4/imports" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### POST /api/v1/custom-providers/<id>/imports

Import a FOCUS 1.x CSV (text/csv, 10 MB max). Replaces the months in the file; errors are 422 with line numbers and store nothing. Scope: `custom-providers:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.
- `dryRun`: 1 to preview per-month totals and before/after without storing. Schema: `{"type":"string","enum":["1"]}`.
- `spread`: 0 books multi-day charges on their start day instead of spreading them (default 1). Schema: `{"type":"string","enum":["0","1"]}`.

```sh
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/v1/custom-providers/cp-a1b2c3d4/imports?dryRun=1" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: text/csv' \
  --data-binary @costs.csv
```

### GET /api/v1/unit-metrics

Unit-cost metrics with a summary of their stored daily values. Scope: `unit-metrics:read`. Success: 200.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/unit-metrics" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### POST /api/v1/unit-metrics

Create a business metric ({ name, unit, kind?: count|revenue, currency? (revenue), source: csv|api|cloudwatch|datadog|metronome, cloudwatch? | datadog? { connectionId, query, rollup } | metronome? { connectionId, measure, billableMetricId?, customerIds? }, scope? }; max 50). Scope: `unit-metrics:write`. Success: 201.

```sh
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/v1/unit-metrics" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Orders","unit":"order","source":"api","scope":{"filters":{"service":["AmazonEC2","AmazonRDS"]}}}'
```

### GET /api/v1/unit-metrics/<id>

One unit metric. Scope: `unit-metrics:read`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/unit-metrics/um-a1b2c3d4" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### PUT /api/v1/unit-metrics/<id>

Update a unit metric (full replace of the definition; stored values kept). Scope: `unit-metrics:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X PUT "$SIGHTLINE_HOST/api/v1/unit-metrics/um-a1b2c3d4" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Orders","unit":"order","source":"api","scope":{"filters":{"service":["AmazonEC2","AmazonRDS"]}}}'
```

### DELETE /api/v1/unit-metrics/<id>

Delete a unit metric, its stored values and its dashboard widgets. Scope: `unit-metrics:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X DELETE "$SIGHTLINE_HOST/api/v1/unit-metrics/um-a1b2c3d4" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/unit-metrics/<id>/points

A unit metric's stored daily values, oldest first. Scope: `unit-metrics:read`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/unit-metrics/um-a1b2c3d4/points" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### POST /api/v1/unit-metrics/<id>/points

Store daily values: JSON { points: [{ date, value }] } or a date,value CSV (1 MB, 5000 points max). Any invalid row stores nothing. Scope: `unit-metrics:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.
- `mode`: merge (default) overwrites matching dates; replace keeps only the uploaded points. Schema: `{"type":"string","enum":["merge","replace"]}`.

```sh
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/v1/unit-metrics/um-a1b2c3d4/points?mode=merge" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"points":[{"date":"2026-10-01","value":1200},{"date":"2026-10-02","value":1350}]}'
```

Or as CSV (`date,value` lines, header optional):

```sh
curl --fail-with-body -X POST "$SIGHTLINE_HOST/api/v1/unit-metrics/um-a1b2c3d4/points?mode=merge" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'Content-Type: text/csv' \
  --data-binary @orders.csv
```

### DELETE /api/v1/unit-metrics/<id>/points

Clear every stored daily value of a unit metric. Scope: `unit-metrics:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.

```sh
curl --fail-with-body -X DELETE "$SIGHTLINE_HOST/api/v1/unit-metrics/um-a1b2c3d4/points" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/gross-margin

Gross margin for a revenue metric: revenue − allocated cost and margin % per day, ISO week and month, plus totals. The key also needs unit-metrics:read. Cost side: policy + team (a showback team: direct cost plus its shared-pool share), or filter / filter.<dim> / vtag (cost explorer rules), else the metric's own cost scope. Revenue and cost must share one currency (409 otherwise; no FX). Days without a revenue value are excluded and listed in missingDays. format=csv returns the chosen period. Scope: `costs:read`. Success: 200. **Sightline Enterprise** (Gross margin).

- `metric`: Revenue metric id (required). Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.
- `start`: Inclusive start date. Schema: `{"type":"string","pattern":"^\\d{4}-\\d{2}-\\d{2}$"}`.
- `end`: Exclusive end date. Schema: `{"type":"string","pattern":"^\\d{4}-\\d{2}-\\d{2}$"}`.
- `costMetric`: Cost basis (default unblended). Schema: `{"type":"string","enum":["unblended","net_unblended","amortized","net_amortized"]}`.
- `filter`: Sightline filter expression for the cost side. Schema: `{"type":"string","maxLength":4000}`.
- `policy`: Allocation policy id (with team). Schema: `{"type":"string"}`.
- `team`: Team value in that policy (with policy). Schema: `{"type":"string"}`.
- `format`: json (default) or csv. Schema: `{"type":"string","enum":["json","csv"]}`.
- `period`: CSV rows (default daily). Schema: `{"type":"string","enum":["daily","weekly","monthly"]}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/gross-margin" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/metric-connections

Business metric connections (Datadog metrics query, Metronome): name, kind, site, key hints and last test, plus the last sync per metric. Never returns keys. Scope: `unit-metrics:read`. Success: 200. **Sightline Enterprise** (SaaS cost connectors).

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/metric-connections" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/llm-usage

LLM / AI spend breakdown across connected providers, gateways (LiteLLM, Kong AI Gateway, Cloudflare AI Gateway), Cursor, Fireworks AI, Baseten, ElevenLabs and OpenTelemetry, de-duplicated across sources (billed > gateway > telemetry for cost; telemetry keeps attribution), with a reconciliation summary. Scope: `llm-usage:read`. Success: 200. **Sightline Enterprise** (AI vendor spend).

- `start`: First day (YYYY-MM-DD, UTC). Default: 30 days before end. Schema: `{"type":"string","pattern":"^\\d{4}-\\d{2}-\\d{2}$"}`.
- `end`: Day after the last day (exclusive). Default: today (UTC). At most 31 days. Schema: `{"type":"string","pattern":"^\\d{4}-\\d{2}-\\d{2}$"}`.
- `groupBy`: model, key, provider (source), vendor (who bills it), project, day, developer, team, app, customer, agent, feature, environment, unit, or extra:<attribute>. Schema: `{"type":"string"}`.
- `dedupe`: 1 (default) de-duplicates across sources; 0 returns the naive per-source sum for audit. Schema: `{"type":"string","enum":["0","1"]}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/llm-usage?start=2026-10-01&end=2026-10-31&groupBy=team" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### GET /api/v1/llm-usage/reconciliation

Billed vs usage-estimated LLM spend per billing vendor and day: variance (USD and %), overlap removed, unmatched usage records with reasons, attribution coverage and confidence. Scope: `llm-usage:read`. Success: 200. **Sightline Enterprise** (AI vendor spend).

- `start`: First day (YYYY-MM-DD, UTC). Schema: `{"type":"string","pattern":"^\\d{4}-\\d{2}-\\d{2}$"}`.
- `end`: Day after the last day (exclusive). At most 31 days. Schema: `{"type":"string","pattern":"^\\d{4}-\\d{2}-\\d{2}$"}`.

```sh
curl --fail-with-body -X GET "$SIGHTLINE_HOST/api/v1/llm-usage/reconciliation?start=2026-10-01&end=2026-10-31" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

### DELETE /api/v1/custom-providers/<id>/imports

Clear one month of a custom provider's imported data. Scope: `custom-providers:write`. Success: 200.

- `id`: Resource id. Schema: `{"type":"string","pattern":"^[a-z0-9][a-z0-9-]{0,40}$"}`.
- `month`: Month to clear (YYYY-MM). Schema: `{"type":"string","pattern":"^\\d{4}-\\d{2}$"}`.

```sh
curl --fail-with-body -X DELETE "$SIGHTLINE_HOST/api/v1/custom-providers/cp-a1b2c3d4/imports?month=2026-10" \
  -H "Authorization: Bearer $SIGHTLINE_API_KEY"
```

## Session API inventory (not the public v1 contract)

These UI/internal routes are listed for completeness from the RBAC table, not promised as stable external integrations. Their request bodies are in the corresponding route files. Prefer v1/MCP for supported automation. The requirement is the minimum role or a special token type; confirmation, ownership and MFA checks can additionally apply. The bootstrap API secret acts as admin except where an explicit signed-in user is required.

| Route | Methods and minimum access |
|---|---|
| `/api/auth/login` | POST: public |
| `/api/auth/setup` | GET: public; POST: public |
| `/api/auth/mfa/verify` | POST: public |
| `/api/auth/logout` | POST: public |
| `/api/auth/oidc/login` (Enterprise) | GET: public |
| `/api/auth/oidc/callback` (Enterprise) | GET: public |
| `/api/auth/saml/login` (Enterprise) | GET: public |
| `/api/auth/saml/acs` (Enterprise) | POST: public |
| `/api/auth/saml/metadata` (Enterprise) | GET: public |
| `/api/auth/me` | GET: viewer |
| `/api/about` | GET: viewer |
| `/api/admin/updates/check` | POST: admin |
| `/api/admin/pricing` | GET: admin |
| `/api/admin/pricing/sync` | POST: admin |
| `/api/admin/pricing/restore` | POST: admin |
| `/api/cron/run` | POST: cron |
| `/api/health` | GET: public |
| `/api/admin/api-keys` | GET: admin; POST: admin |
| `/api/admin/api-keys/[id]` | DELETE: admin |
| `/api/ask` (Enterprise) | GET: viewer; POST: viewer |
| `/api/ai-spend` | GET: viewer |
| `/api/ai-spend/scenarios` | POST: viewer |
| `/api/aws/anomalies` | GET: viewer |
| `/api/aws/budgets` | GET: viewer; POST: editor; DELETE: editor |
| `/api/aws/commitments` | GET: viewer |
| `/api/aws/costs` | GET: viewer |
| `/api/aws/network-flow` | GET: viewer |
| `/api/aws/cur/test` | POST: admin |
| `/api/connect` | GET: viewer; POST: admin; DELETE: admin |
| `/api/llm-config` | GET: viewer; PUT: admin |
| `/api/opportunities/[id]/explain` | POST: editor |
| `/api/scan` | GET: viewer; POST: editor |
| `/api/scan/export` | GET: viewer |
| `/api/scan/latest` | GET: viewer |
| `/api/scan/runs` | GET: viewer |
| `/api/setup` | GET: viewer |
| `/api/setup/[module]` | GET: viewer; PUT: admin |
| `/api/setup/[module]/external-id` | POST: admin |
| `/api/setup/[module]/role-kit` | GET: admin |
| `/api/setup/[module]/role-template` | GET: admin |
| `/api/setup/[module]/scan` | POST: editor |
| `/api/setup/[module]/test` | POST: admin |
| `/api/jira/issues` (Enterprise) | GET: viewer; POST: editor |
| `/api/admin/access` | GET: admin; PUT: admin |
| `/api/admin/audit` | GET: admin |
| `/api/admin/jira` (Enterprise) | GET: admin; PUT: admin |
| `/api/admin/licence` | GET: admin |
| `/api/admin/jira/test` (Enterprise) | POST: admin |
| `/api/admin/notifications` | GET: admin; PUT: admin |
| `/api/admin/notifications/test` | POST: admin |
| `/api/admin/schedule` | GET: admin |
| `/api/admin/users` | GET: admin; POST: admin |
| `/api/admin/users/[id]` | PATCH: admin; DELETE: admin |
| `/api/auth/password` | POST: viewer |
| `/api/auth/mfa` | GET: viewer |
| `/api/auth/mfa/setup` | POST: viewer |
| `/api/auth/mfa/enable` | POST: viewer |
| `/api/auth/mfa/disable` | POST: viewer |
| `/api/auth/mfa/recovery-codes` | POST: viewer |
| `/api/virtual-tags` | GET: viewer; POST: editor |
| `/api/virtual-tags/preview` | POST: editor |
| `/api/virtual-tags/[id]` | GET: viewer; PUT: editor; DELETE: editor |
| `/api/allocation` | GET: viewer; POST: editor |
| `/api/allocation/[id]` | GET: viewer; PUT: editor; DELETE: editor |
| `/api/allocation/[id]/showback` | GET: viewer |
| `/api/unit-metrics` | GET: viewer; POST: editor |
| `/api/unit-metrics/[id]` | GET: viewer; PUT: editor; DELETE: editor |
| `/api/unit-metrics/[id]/points` | GET: viewer; POST: editor; DELETE: editor |
| `/api/unit-metrics/[id]/sync` | POST: editor |
| `/api/unit-costs` | GET: viewer |
| `/api/gross-margin` (Enterprise) | GET: viewer |
| `/api/metric-connections` (Enterprise) | GET: viewer; POST: admin |
| `/api/metric-connections/[id]` (Enterprise) | PUT: admin; DELETE: admin |
| `/api/metric-connections/[id]/test` (Enterprise) | POST: admin |
| `/api/custom-providers` | GET: viewer; POST: editor |
| `/api/custom-providers/[id]` | GET: viewer; PUT: editor; DELETE: editor |
| `/api/custom-providers/[id]/imports` | GET: viewer; POST: editor; DELETE: editor |
| `/api/saas-connections` (Enterprise) | GET: viewer; POST: admin |
| `/api/saas-connections/[id]` (Enterprise) | PUT: admin; DELETE: admin |
| `/api/saas-connections/[id]/test` (Enterprise) | POST: admin |
| `/api/saas-connections/[id]/sync` (Enterprise) | POST: editor |
| `/api/saas-connections/[id]/workloads` (Enterprise) | GET: viewer |
| `/api/saas-connections/[id]/cost-by-tag` (Enterprise) | GET: viewer |
| `/api/k8s/clusters` | GET: viewer; POST: admin |
| `/api/k8s/clusters/[id]` | PUT: admin; DELETE: admin |
| `/api/k8s/clusters/[id]/test` | POST: admin |
| `/api/k8s/costs` | GET: viewer |
| `/api/k8s/reconcile` | GET: viewer |
| `/api/k8s/rightsizing` | GET: viewer |
| `/api/llm-usage` (Enterprise) | GET: viewer |
| `/api/llm-usage/reconciliation` (Enterprise) | GET: viewer |
| `/api/llm-usage/sources` (Enterprise) | GET: viewer; POST: admin |
| `/api/llm-usage/sources/[id]` (Enterprise) | PUT: admin; DELETE: admin |
| `/api/llm-usage/sources/[id]/test` (Enterprise) | POST: admin |
| `/api/llm-usage/telemetry` (Enterprise) | GET: viewer; POST: admin |
| `/api/llm-usage/telemetry/[id]` (Enterprise) | DELETE: admin |
| `/api/llm-usage/telemetry/[id]/rotate` (Enterprise) | POST: admin |
| `/api/otlp/v1/[signal]` (Enterprise) | POST: public |
| `/api/kong/v1/log` (Enterprise) | POST: public |
| `/api/iac/settings` (Enterprise) | GET: viewer; PUT: admin |
| `/api/iac/connections` (Enterprise) | GET: viewer |
| `/api/iac/connections/github/manifest` (Enterprise) | POST: admin |
| `/api/iac/connections/github/callback` (Enterprise) | GET: admin |
| `/api/iac/connections/github/installed` (Enterprise) | GET: admin |
| `/api/iac/connections/bitbucket` (Enterprise) | POST: admin |
| `/api/iac/connections/gitlab` (Enterprise) | POST: admin |
| `/api/iac/connections/bitbucket-dc` (Enterprise) | POST: admin |
| `/api/iac/connections/[id]` (Enterprise) | DELETE: admin |
| `/api/iac/connections/[id]/sync` (Enterprise) | POST: admin |
| `/api/iac/repos` (Enterprise) | GET: viewer |
| `/api/iac/repos/[id]` (Enterprise) | PUT: admin |
| `/api/iac/repos/[id]/protection` (Enterprise) | POST: admin |
| `/api/iac/repos/[id]/candidates` (Enterprise) | GET: viewer |
| `/api/iac/repos/[id]/preview` (Enterprise) | POST: editor |
| `/api/iac/repos/[id]/propose` (Enterprise) | POST: admin |
| `/api/iac/repos/[id]/batch/preview` (Enterprise) | POST: editor |
| `/api/iac/repos/[id]/batch/propose` (Enterprise) | POST: admin |
| `/api/iac/changes` (Enterprise) | GET: viewer |
| `/api/iac/changes/refresh` (Enterprise) | POST: admin |
| `/api/iac/changes/verify` (Enterprise) | POST: admin |
| `/api/iac/audit` (Enterprise) | GET: admin |
| `/api/reports` | GET: viewer; POST: editor |
| `/api/reports/[id]` | GET: viewer; PUT: editor; DELETE: editor |
| `/api/reports/[id]/send` | POST: editor |
| `/api/reports/[id]/annotations` | GET: viewer; POST: editor |
| `/api/reports/[id]/annotations/[annotationId]` | DELETE: editor |
| `/api/dashboards` | GET: viewer; POST: editor |
| `/api/dashboards/[id]` | GET: viewer; PUT: editor; DELETE: editor |
| `/api/reports/[id]/pdf` | GET: viewer |
| `/api/dashboards/[id]/pdf` | GET: viewer |
| `/api/dashboards/[id]/shares` | GET: admin; POST: admin |
| `/api/dashboards/[id]/shares/[shareId]` | PUT: admin; DELETE: admin |
| `/api/share/[token]/pdf` | GET: public |
| `/api/notifications/channels` | GET: editor |
