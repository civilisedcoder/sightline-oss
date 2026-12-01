# End-to-end tests against Floci (local AWS emulator)

`npm run test:floci` runs Sightline against [Floci](https://github.com/floci-io/floci),
a local AWS emulator on `http://localhost:4566`. It costs $0 and never touches real AWS.

## Run it

```bash
# Floci 2.4.0 native binary (no Docker). Release assets were empty at 2.4.0, so the
# binary was taken from the official image floci/floci:2.4.0 (/app/application).
install -m 755 application ~/.local/bin/floci-aws

# Terraform cases need the AWS provider from a local filesystem mirror:
SIGHTLINE_TF_MIRROR=/path/to/tfmirror npm run test:floci
```

`scripts/floci/run.sh`:

1. Removes every `AWS_*` variable from the environment, then sets dummy credentials (`test`/`test`)
   with `AWS_CONFIG_FILE` and `AWS_SHARED_CREDENTIALS_FILE` set to `/dev/null`, so no profile or stored key can be read.
2. Sends any non-loopback HTTP(S) to a dead proxy (`127.0.0.1:9`), so an accidental call to
   `*.amazonaws.com` fails closed.
3. Reuses Floci if it is already running on :4566. Otherwise it starts `floci-aws` (or `FLOCI_BIN`) with
   `FLOCI_SERVICES_IAM_ENFORCEMENT_ENABLED=true`, so trust policies, ExternalId and
   role permissions are really enforced.
4. Seeds resources with `scripts/floci/seed.sh` (aws CLI with an explicit `--endpoint-url`).
5. Runs the core suite `src/test/floci/floci.test.ts` (no licence), both with `SIGHTLINE_AWS_ENDPOINT=http://localhost:4566`.

## Endpoint override

`SIGHTLINE_AWS_ENDPOINT` (in `src/lib/aws/endpoint.ts`) points every Sightline AWS SDK client, plus the
hand-written CloudWatch Logs client, at the emulator. It has three safeguards:

- It is off by default.
- It only accepts loopback origins (`localhost`, `127.0.0.1`, `[::1]`).
- It is refused when `NODE_ENV=production` unless `SIGHTLINE_AWS_ENDPOINT_ALLOW_PROD=1`.

When it is set, S3 clients use path-style addressing.

## What is seeded (us-east-1 and eu-west-2)

- **EC2:** an idle m5.large with near-zero CPU and network over 3 h of 5-minute datapoints, an unattached 100 GiB gp2 volume, and an attached 500 GiB gp2 volume.
- **Elastic IPs:** an unassociated Elastic IP.
- **NAT:** a NAT gateway with zero bytes processed.
- **RDS:** a PostgreSQL db.m5.large on gp2 with zero `DatabaseConnections`.
- **CloudWatch Logs:** one log group that never expires (with data) and one with 14-day retention.
- **IAM:** `SightlineReadOnly` and `SightlinePlan` roles that trust the account only with ExternalId `floci-external-id-1234`. `SightlineReadOnly` has exactly `docs/saas-customer-permissions.json`.
- **Organizations:** an org plus one member account.
- **KMS:** two KMS keys, with rotation on for the first.
- **S3:** CUR and Athena-results buckets, and one bucket with public access not blocked.
- **Budgets:** one budget.
- **Bedrock invocation logs (us-east-1):** a log bucket with one gzipped log object for yesterday (two invocations with `requestMetadata` and prompt text), a large-body `data/` object and an unrelated object. `SightlineReadOnly` also gets the `SightlineBedrockInvocationLogsRead` policy from the role templates' `BedrockInvocationLogBucket` option.

- **Network flow cost (us-east-1):** a VPC with a NAT gateway in AZ a shared by private subnets in AZs a and b, three ENIs (two API, one RDS-described), a VPC flow log to S3 with a custom format, one gzipped flow-log object two days old (S3 traffic through the NAT, API ↔ DB across and within AZs, a REJECT record), another account's object and an unrelated object, plus a CloudWatch Logs group with a flow record. `SightlineReadOnly` gets `SightlineNetworkFlowRead`, the statements from `deploy/in-account/network-flow` (except `logs:StartQuery` on `*`, because Floci doesn't match log-group ARNs for StartQuery). `SightlineBaseOnly` has only the base customer policy.

## Coverage and results (Floci 2.4.0, 3 Nov 2026)

| Area | Result | Notes |
|---|---|---|
| STS AssumeRole + ExternalId | Pass | Wrong ExternalId is refused. A write (TerminateInstances) through the assumed role is denied. |
| Organizations | Pass | DescribeOrganization, ListAccounts (ACTIVE only). |
| Multi-region scan | Pass | Live scan of 2 regions through the assumed role, 0 failed checks. Region discovery works. |
| EC2 / EBS / Elastic IP | Pass | Unattached EBS, gp2 EBS, unassociated Elastic IP. |
| EC2 idle, NAT idle, RDS idle | Pass (logic on Floci data) | Floci can't backdate resources, so the live scan correctly skips them as younger than 14 days. The checks' idle logic is run on Floci's real CloudWatch datapoints. Floci omits RDS `InstanceCreateTime`. |
| RDS gp2 storage | Pass | |
| CloudWatch (GetMetricData) | Pass | |
| CloudWatch Logs retention | Pass | Signed hand-written client over http. A group is flagged only once old enough to save anything. |
| S3 Public Access Block | Pass | Only the unblocked bucket is flagged. |
| KMS encryption at rest | Pass | Seal/open, encryption context enforced, on-demand key-material rotation, and moving to a new key via `SIGHTLINE_KMS_KEY_ID_PREVIOUS`. |
| Cost Explorer | Pass | Floci returns synthetic costs. |
| Filter language | Pass | Expressions run against Floci's real `GetCostAndUsage`. A simple filter is sent as a classic filter; `NOT` and `OR` are sent as `Not` / `Or` Expressions, which Floci applies. `LIKE` is grouped and matched in memory. `A` and `NOT A` add up to the whole bill, and one expression covers AWS and AI spend; AWS is skipped when no AWS line can match. Floci prices its lines at $0, so the test wrapper re-prices each returned line at $1. A real `terraform plan`, run with the provider binary built from source, checks report, budget and virtual tag filters against Sightline's validate route. Bad expressions fail the plan with the column. Cost Explorer `ABSENT` (empty tag) is not covered: Floci returned no lines for it. |
| Budgets | Pass | |
| S3 + Glue + Athena (CUR) | Partial | Floci executes Athena SQL in a DuckDB sidecar container, which needs Docker. Without Docker the query FAILS; the test checks that Sightline reports that as an error. |
| Terraform plan + in-place-only assertion | Pass | Real terraform 1.9.8 and AWS provider 6.71.0. The plan role is assumed through Floci STS with ExternalId and a read-only session policy. gp2 → gp3 passes; a replacement is rejected; an unknown role fails the gate. |
| Bedrock invocation logs | Pass | Through the assumed role and IAM enforcement: only this account's log prefix is listed and read, the `data/` object is never fetched (and explicitly denied), an unrelated object is denied, and no prompt text is kept. Floci has no Bedrock control plane or Bedrock billing data, so `auto` discovery and the cost split are covered by unit tests with mocks. |
| Network flow cost | Pass (S3 source + topology); Partial (Logs Insights, Athena, bill) | Through the assumed role: the topology loads (ENIs and AZs, NAT ENI, NAT default route, AWS-managed S3 prefix list, flow logs). The base-only role is denied the describes. Only this account's `vpcflowlogs/` prefix is listed and read. End-to-end attribution with an injected bill gives 60 GB NAT and 40 GB inter-AZ, caps at the bill and raises the S3 gateway-endpoint opportunity. Floci Cost Explorer has no data-transfer lines, so the report warns that nothing is priced. Floci Logs Insights lacks `parse`/`stats`, and its Athena needs Docker, so those two tests only check that the queries are submitted and that failures are surfaced. |
| Plan cost Action | Pass | Real `terraform show -json` for EC2, EBS, NAT and RDS. Every resource is priced. |
| Compute Optimizer | Not testable | Floci has no Compute Optimizer, and Sightline does not call it. |
| Pricing API | Not used at runtime | Floci supports it, but Sightline uses checked-in price tables (`scripts/gen-*-prices.py`). |

## Still needs real AWS

- **Athena SQL over real CUR 2.0 data:** needs Docker for Floci, or real AWS.
- **Cost Explorer and anomalies:** real numbers and resource-level data. Floci's values are synthetic.
- **Resources older than 14 days:** live idle detection for EC2, NAT and RDS.
- **Compute Optimizer:** not emulated.
- **Bedrock model catalog and inference profiles:** not emulated by Floci 2.4.0.
- **Network flow cost on real data:** real flow-log volumes and data-transfer bill lines, Logs Insights `parse`/`stats` and Athena flow tables.
- **Real IAM edge cases:** SCPs, permission boundaries, and cross-account Organizations member-role chaining.

## Full Community image smoke (Docker, Compose, Kubernetes)

`scripts/e2e/oss-smoke.sh` builds the container image, starts Floci if needed, seeds the same idle/waste resources, and walks a real operator journey against **the packaged app** (not the unit-test process):

1. Sign in with the bootstrap secret, create a named admin, create a scoped API key.
2. Add the seeded read-only role (`sts:AssumeRole` + External ID) through `POST /api/connect`.
3. Run a scan, list opportunities, create a saved report, call `/api/v1/*` and the MCP server.

```sh
./scripts/e2e/oss-smoke.sh                  # docker, compose and kind
./scripts/e2e/oss-smoke.sh --mode compose   # one path only
```

The script never uses real AWS credentials. The Sightline container reaches Floci at `http://host.docker.internal:4566` (`SIGHTLINE_AWS_ENDPOINT` plus an explicit host allow-list). See [Deploy with Docker](../deploy-docker.md) and [Deploy on Kubernetes](../deploy-kubernetes.md).

