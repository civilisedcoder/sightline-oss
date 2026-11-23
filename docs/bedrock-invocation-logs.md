# Bedrock invocation-log enrichment

Splits billed Amazon Bedrock spend per request, using the model invocation logs
that Bedrock already writes to S3 in your account. Each billed Bedrock cost row
is divided by token share across the logged invocations that produced it, and
each share carries that invocation's `requestMetadata` (for example `team`,
`feature`, `customer_id`) and its normalised IAM principal. The results appear
on the AI Spend page (`/llm`) as extra **By …** panels and an **invocation-log
enrichment** coverage panel.

Off by default. Read-only. Runs inside your account like the rest of Sightline:
the logs never leave it.

## How the split works

1. **Logs.** For each scanned account × Region, Sightline reads the S3
   destination of the Bedrock logging configuration
   (`bedrock:GetModelInvocationLoggingConfiguration`), or the destination you
   configure, and lists only
   `{prefix}/AWSLogs/{account}/BedrockModelInvocationLogs/{region}/YYYY/MM/DD/`
   for each day in the AI Spend window. Objects under a `data/` prefix (bodies
   over 100 KB) are never read. From each record only the day, account,
   Region, model id, operation, IAM principal, `requestMetadata` and the
   input / output / cache-read / cache-write token counts are kept. **Prompt
   and completion text is discarded while parsing and never stored.**
2. **Billed rows.** One Cost Explorer query (DAILY, grouped by SERVICE ×
   USAGE_TYPE, filtered to Bedrock and its "(Amazon Bedrock Edition)"
   marketplace lines) gives each billed row. The model comes from the
   marketplace service name or the usage type; the token kind, Region and
   global inference scope come from the usage type.
3. **Join.** A row and a log slice must agree on day, model and token kind.
   Region and global scope are qualifiers: a row that does not report one
   matches any value, but slices that an exactly qualified row can claim are
   left to that row. Model ids are resolved through the Bedrock model catalog
   and inference profiles, then the verified price table. Unrecognised models
   are reported, never guessed.
4. **Split.** Each matched row is split in proportion to logged tokens. When
   CloudWatch (`AWS/Bedrock` `InputTokenCount` etc., daily) counted more tokens
   than the logs hold for that day, model and Region, only the logged share is
   split and the rest stays **unattributed** (for example logging was enabled
   mid-window). Splits always add back to the billed row.
5. **Never split:** batch inference (not logged by Bedrock), priority / flex /
   provisioned throughput rows, non-token rows (knowledge bases, guardrails,
   images) and rows whose model is unknown. They stay unattributed and the
   coverage panel lists them by reason.

Dimensions are namespaced (`invocation:team`, `invocation:iam-principal`), so
a cost-allocation tag with the same key (`team`) is never double counted. IAM
principals are shown like Vantage's `principal_id`: Identity Center sessions
as the session name, other assumed roles as `role/session`, users and roles by
name. Up to 25 values per dimension are shown; the rest are grouped as
"(other values)".

## Turn it on

1. Enable **model invocation logging** to S3 in each Region where you call
   Bedrock (Bedrock console → Settings). CloudWatch-only logging is not read.
2. Attach `requestMetadata` to your calls (Converse `requestMetadata`, or the
   `X-Amzn-Bedrock-Request-Metadata` header for InvokeModel) with stable,
   low-cardinality keys such as `team`, `feature` and `environment`. Never put
   personal data or secrets in metadata.
3. Grant the read permissions (below) to the role Sightline uses.
4. Set the environment variables and run a scan.

| Variable | Meaning |
| --- | --- |
| `SIGHTLINE_BEDROCK_INVOCATION_LOGS` | `auto`: discover the S3 destination per account × Region. Or an explicit list, `us-east-1=s3://bucket/prefix,eu-west-2=s3://other`. Unset or `off`: disabled. |
| `SIGHTLINE_BEDROCK_LOG_METADATA_KEYS` | Optional, up to 5 `requestMetadata` keys to show (default: the 5 keys carrying the most tokens). The IAM principal is always shown. |
| `SIGHTLINE_BEDROCK_LOG_MAX_OBJECTS` | Max log objects read per scan (default 5000). Unread usage stays unattributed and the source is marked partial. |
| `SIGHTLINE_BEDROCK_LOG_MAX_OBJECT_MB` | Max size per object, compressed and decompressed (default 50). |

## Permissions (read-only, opt-in)

Every template has an optional, empty-by-default bucket parameter that adds
one inline policy, `SightlineBedrockInvocationLogsRead`:

| Template | Parameter |
| --- | --- |
| `deploy/customer-role/sightline-read-only-role.yaml` | `BedrockInvocationLogBucket` |
| `deploy/llm-bedrock-role/sightline-bedrock-read-only-role.yaml` | `BedrockInvocationLogBucket` |
| `deploy/in-account/cloudformation/sightline-scanner.yaml` / `sightline-member-role.yaml` | `BedrockInvocationLogBucket` |
| `deploy/in-account/terraform` / `terraform/member-role` | `bedrock_invocation_log_bucket` |

The policy grants:

- `bedrock:GetModelInvocationLoggingConfiguration` (`*`; it has no resource).
- `s3:ListBucket` on the bucket, only for prefixes matching
  `*AWSLogs/<this account>/BedrockModelInvocationLogs/*`.
- `s3:GetObject` on `<bucket>/*AWSLogs/<this account>/BedrockModelInvocationLogs/*` only.
- An explicit **Deny** of `s3:GetObject` on `*/BedrockModelInvocationLogs/*/data/*`
  (large request and response bodies).

For a StackSet across member accounts, the bucket parameter accepts a `*`
pattern (for example `bedrock-logs-*`). If the bucket uses SSE-KMS, add
`kms:Decrypt` on that key yourself (with a `kms:ViaService` condition for
S3); without it, reads fail with a clear "Read log objects" finding.

Extra cost in your account: one Cost Explorer request page per scan ($0.01
each), S3 LIST and GET requests for the log objects, and one CloudWatch
`GetMetricData` call per account × Region for coverage.

## Limits

- Shown on the AI Spend page (and the AI Spend API) only. The split rows are
  not yet available in the cost explorer, saved reports, virtual tags or
  budgets.
- Cost Explorer granularity: rows are daily per usage type, not per CUR line,
  so per-principal scoping that CUR 2.0 caller-identity data allows is not used.
- Streaming vs non-streaming and Standard vs other tiers are not distinguished
  beyond what the usage type says; non-standard tiers are never split.
- Logs are read on each scan within the window (no incremental index yet), so
  very large log volumes hit the object cap; raise it or narrow the window.
- Tested with unit tests (mocked AWS) and against Floci's S3 with IAM
  enforcement (`npm run test:floci`); Floci has no Bedrock control plane, so
  discovery (`auto`) is covered by mocks only. Not yet run on a live account.
