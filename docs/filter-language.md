# Filter language

Sightline accepts a small, VQL-style filter language for cost data, so you can write a filter as one line of text.
The same text is accepted by the cost explorer, saved reports, budgets, virtual tag rules, the public API and the Terraform provider.

```sql
costs.provider = 'aws' AND costs.service IN ('AmazonEC2', 'AmazonRDS') AND NOT costs.region LIKE 'us-%'
```

Expressions compile into the filter model that virtual tags already use, so there is one query engine:

- **CUR 2.0 / Athena:** a filter becomes a SQL `WHERE` clause with bound parameters. Values are never pasted into the SQL.
- **Cost Explorer:** the filter is sent as a Cost Explorer filter where Cost Explorer can express it, or applied in memory otherwise (see [Where filtering happens](#where-filtering-happens)).
- **AI spend and custom providers:** the filter is applied to their cost lines.

The results are deterministic: the same filter over the same data always gives the same answer.

## Syntax

| Element | Form |
| --- | --- |
| Comparison | `<field> <operator> <value>` |
| Combine | `AND`, `OR`, `NOT`, parentheses. Precedence is `NOT` > `AND` > `OR` |
| Values | Single-quoted strings: `'AmazonEC2'`. Write a quote inside a value as two quotes: `'O''Brien'` |
| Keywords | Case-insensitive (`and`, `In`, `LIKE` …). Field names are lower case |

There are no numbers, double-quoted strings or functions. Quote every value, for example `'123456789012'`.

### Operators

| Operator | Meaning |
| --- | --- |
| `=` / `!=` (or `<>`) | equals / does not equal |
| `IN (...)` / `NOT IN (...)` | any of up to 50 values / none of them |
| `LIKE` / `NOT LIKE` | `%` matches any run of characters and `_` matches one character. `\%`, `\_` and `\\` match those characters literally. Matching is case-sensitive |
| `IS NULL` / `IS NOT NULL` | the value is empty / is not empty. `= NULL` and `!= NULL` mean the same |

### Fields

| Field | Dimension |
| --- | --- |
| `costs.provider` | Provider: `AWS` (`'aws'` is accepted), a custom provider name such as `Datadog`, or an AI vendor |
| `costs.account_id` (`costs.account`) | Linked account ID |
| `costs.service` | Service, e.g. `AmazonEC2` |
| `costs.region` | Region code, e.g. `eu-west-2` |
| `costs.resource_id` | Resource ID or ARN (CUR only; see below) |
| `costs.usage_type` (`costs.subcategory`) | Usage type |
| `ai.model`, `ai.developer`, `ai.team`, `ai.app`, `ai.source` | AI vendor spend dimensions (Sightline Enterprise) |
| `tags.<key>` or `tags['<key>']` | Value of a cost allocation tag. Use the bracket form for keys that are not plain identifiers, e.g. `tags['aws:createdBy']` |
| `vtags['<virtual-tag-id>']` | Value of a [virtual tag](user-guide.md), by its ID |

The bare names (`service`, `region`, `ai_team` …) work too. Sightline always writes filters back in the `costs.` / `ai.` form.

A filter can only match dimensions that a cost line has. On an AWS line every `ai.*` field is empty. On an AI or custom-provider line, `costs.provider` is the vendor name.

### Tags

```sql
tags.team = 'payments'                      -- value of tag "team"
tags['cost-center'] IN ('cc-1', 'cc-2')
tags.team IS NULL                           -- untagged for "team"
tags.team LIKE 'pay%' OR tags.env != 'prod' -- != also matches lines without the tag
```

`!=`, `NOT IN` and `NOT LIKE` on a tag also match lines that don't have the tag, the same in CUR, Cost Explorer and memory. Add `AND tags.env IS NOT NULL` to exclude them.

The Vantage VQL pair forms are accepted and converted. In the pair form a negative operator (`tags.name = 'env' AND tags.value != 'prod'`) only matches lines that have the tag:

| VQL | Sightline equivalent |
| --- | --- |
| `tags.name = 'team' AND tags.value = 'ml'` | `tags.team = 'ml'` |
| `tags.name = 'team'` | `tags.team IS NOT NULL` |
| `(tags.name, tags.value) IN (('team','ml'), ('env','prod'))` | `tags.team = 'ml' AND tags.env = 'prod'` (Vantage's documented semantics) |

### Virtual tags

A `vtags['<id>'] = 'value'` (or `IN`) condition must be joined with `AND` at the top level of the filter, and each filter can have only one. It is resolved by the virtual tag engine, so backfill and rule order apply. `vtags[...]` cannot be used inside virtual tag rules.

## Where you can use it

| Place | How |
| --- | --- |
| Cost explorer | The **Filter expression** box, next to the classic filters. The URL keeps it as `filter=` |
| Cost API | `GET /api/aws/costs?filter=…` (session route used by the explorer; CSV export too). Combined with any `filter.<dim>=` parameters by `AND` |
| Saved reports | `filter` field (`POST/PUT /api/v1/reports`). A `filter=` inside `params` is moved into `filter`. Reports show the combined filter text |
| Budgets | Scope `{"kind": "filter", "values": [], "expression": "…"}` |
| Virtual tag rules | A rule takes `"filter": "…"` instead of `conditions`. Rule filters must be a single `AND` group (no `OR`, no `vtags[...]`) of at most 10 conditions |
| Validation | `GET /api/v1/filters/validate?filter=…` or `POST /api/v1/filters/validate {"filter": "…"}`. Any valid API key can call it |
| Terraform | `sightline_report.filter`, `sightline_budget.scope.expression` (with `kind = "filter"`), and `sightline_virtual_tag.rules[].filter`. Checked during `terraform plan`; see [Terraform provider](terraform-provider.md) |
| MCP | The report, budget and virtual tag write tools accept the same fields |

Filters are stored exactly as you wrote them, so Terraform does not show drift. Responses also include the canonical form where it is useful.

### Validate endpoint

```bash
curl -s "$SIGHTLINE/api/v1/filters/validate" -H "Authorization: Bearer $SIGHTLINE_API_KEY" \
  -H 'content-type: application/json' -d '{"filter":"service = \u0027AmazonEC2\u0027 and tags.team in (\u0027ml\u0027)"}'
```

```json
{ "valid": true, "canonical": "costs.service = 'AmazonEC2' AND tags.team = 'ml'", "branches": 1, "usesClassicFilters": true, "compiled": { "where": [[ … ]] } }
```

Invalid input such as `costs.service IN ('a', )` returns `400`. The response includes the position of the error, counted from 0, plus the line and column, counted from 1:

```json
{ "valid": false, "error": "Invalid filter: Expected a quoted value near \")\" (column 24)", "detail": "Expected a quoted value near \")\"", "position": 23, "line": 1, "column": 24 }
```

## Where filtering happens

- **Simple filters** are stored as classic filters. A simple filter uses only `AND` with `=` or `IN`, has one condition per dimension and at most one tag key. Classic filters work with every data source.
- **CUR / Athena** runs any filter in SQL with bound parameters. `LIKE` becomes an anchored regular expression, also bound.
- **Cost Explorer** gets an `And` / `Or` / `Not` filter when the expression uses only `=`, `IN` and `NOT`. A tag that must be empty is sent as `ABSENT`.
  - `LIKE` and empty values on non-tag fields can't be sent to Cost Explorer. The fields involved (at most two) are added to the query grouping and matched in memory.
  - Filters that need more than two such fields, or `costs.resource_id`, return `422` with a request to deploy CUR.
- **Mixed sources:** Sightline first works out what the filter means for AWS lines. If no AWS line can match (for example `ai.team = 'ml'` or `costs.provider = 'Datadog'`), AWS is not queried at all. AI and custom-provider lines are always filtered in memory.

## Limits

- Up to 4,000 characters, 50 values per list, 256 characters per value and 128 characters per `LIKE` pattern.
- Nesting can go 32 levels deep.
- After expanding `OR`s, a filter can have at most 64 branches (`IN` lists don't count), with 50 conditions per branch.

## Not supported (yet)

- These Vantage fields return a clear error: `costs.charge_type`, `costs.category`, `costs.allocation`, `costs.marketplace`, `costs.provider_account_id`, `costs.usage_unit`. Sightline has no charge type or cost category dimension yet.
- The `~*` flexible match operator is not supported. Use `LIKE`.
- `tags.name = NULL` ("no tags at all") is not supported. Use `tags['key'] IS NULL` for each key.
- A `LIKE` pattern cannot match a literal `*` or `?`.
- Virtual tags can only be used as one top-level `AND` condition with `=` or `IN`.
- Unit metric scopes still use classic `filters`.
- The Cost Explorer `Or` / `Not` / `ABSENT` path has been tested against Floci and mocks, not yet against a live AWS account.
