# Terraform PR cost (GitHub Action and Bitbucket Pipelines step)

Sightline prices every Terraform pull request **in your own CI** and keeps one comment on the PR up to date with the monthly cost before, after and the change, per resource, with a confidence level and the caveats. Vantage has no equivalent (its Terraform support configures Vantage itself).

It is read-only by design:

- It reads the JSON of a plan **you** already produce (`terraform show -json <planfile>`). It never runs `terraform`, never applies, never merges and never calls AWS.
- Prices come from Sightline's verified AWS list-price tables bundled into the action (no network call for pricing, no Sightline service involved).
- Its only write is creating or editing **its own** PR comment. The plan JSON (which can contain secrets) never leaves the runner, and the comment only shows resource addresses and the attributes it priced (instance types, classes, sizes).

The source repository is currently private. The examples require repository access or an approved internal mirror; anonymous raw GitHub downloads do not work. Pin to a reviewed commit and secure plan files. Do not run untrusted fork code with privileged pull_request_target credentials.

## GitHub Actions

```yaml
# .github/workflows/terraform-cost.yml
name: Terraform cost
on: pull_request
permissions:
  contents: read        # checkout
  pull-requests: write  # create/update the one cost comment; nothing else
jobs:
  cost:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: hashicorp/setup-terraform@v3
        with:
          terraform_wrapper: false
      # Your own read-only credentials for the plan (for example OIDC into a read-only plan role).
      # The cost step below needs no cloud credentials at all.
      - name: Plan
        working-directory: infra
        run: |
          terraform init -input=false
          terraform plan -input=false -lock=false -out=tfplan
          terraform show -json tfplan > plan.json
      - name: Sightline cost estimate
        uses: civilisedcoder/sightline-oss/actions/terraform-plan-cost@<sightline-commit-sha>  # pin a full commit SHA
        with:
          plan-json: infra/plan.json
          currency: GBP
          fx-rate: "0.79"          # GBP per 1 USD; you choose the rate, Sightline never guesses one
          fail-on-increase: "500"  # optional: fail the check above +£500/month
```

| Input | Default | Meaning |
|---|---|---|
| `plan-json` | (required) | Path to `terraform show -json` output. |
| `currency` | `USD` | Display currency. Anything other than USD needs `fx-rate`. |
| `fx-rate` | | Units of `currency` per 1 USD. AWS publishes list prices in USD only. |
| `aws-region` | `AWS_REGION` | Fallback region for resources whose region the plan doesn't show. |
| `fail-on-increase` | (never fail) | Fail the step when the priced monthly increase is above this amount (in `currency`). |
| `comment` | `auto` | `auto` comments on pull requests; `false` writes the job summary only. |
| `title` | | Label in the heading, e.g. `infra/prod`. Each distinct title gets its own comment, so several Terraform roots in one PR don't overwrite each other. |
| `github-token` | `github.token` | Used only for the comment. |

Outputs: `monthly-delta`, `monthly-before`, `monthly-after`, `unpriced-count`, `currency`. The full report is also written to the job summary.

**Token permissions.** `pull-requests: write` (the issue-comments API accepts it for PRs) and `contents: read`. No `contents: write`, `actions`, `checks` or secrets access. On pull requests from forks GitHub gives a read-only token: the comment is skipped with a warning and the report stays in the job summary; the step does not fail because of it.

## Bitbucket Pipelines

Bitbucket has no marketplace actions, so the step runs the same bundled file with Node 20 or later. Pin it to a commit and check its hash.

```yaml
# bitbucket-pipelines.yml
pipelines:
  pull-requests:
    '**':
      - step:
          name: Terraform cost
          image: hashicorp/terraform:1.9
          script:
            - apk add --no-cache nodejs curl
            - cd infra
            - terraform init -input=false
            - terraform plan -input=false -lock=false -out=tfplan
            - terraform show -json tfplan > plan.json
            - curl -fsSL -o /tmp/sightline-plan-cost.mjs https://raw.githubusercontent.com/civilisedcoder/sightline-oss/<sightline-commit-sha>/actions/terraform-plan-cost/dist/index.mjs
            - echo "<sha256-of-that-file>  /tmp/sightline-plan-cost.mjs" | sha256sum -c -
            - node /tmp/sightline-plan-cost.mjs --plan-json plan.json --currency GBP --fx-rate 0.79 --fail-on-increase 500
```

Add a **secured** repository variable `SIGHTLINE_BITBUCKET_TOKEN` holding a repository access token for that repo only. Bitbucket's REST API scope reference lists commenting under **Pull requests: Read** (`pullrequest`), so start with that scope only. Atlassian's token-permissions page says commenting needs **Pull requests: Write**; if your workspace returns 403 for comments, use Write, but know that it also allows merging, so keep branch restrictions on. The step reads `BITBUCKET_PR_ID`, `BITBUCKET_WORKSPACE` and `BITBUCKET_REPO_SLUG` from Pipelines. Bitbucket markdown has no HTML, so the comment uses plain headings instead of a collapsible section. Every input above also works as a flag (`--currency`) or as an env var (`SIGHTLINE_CURRENCY`).

## What is priced

Only what Sightline can back with a verified AWS On-Demand list price (USD, 730 hours a month) in **us-east-1** and **eu-west-2**. Everything else is listed under "Not priced" with the reason and left out of the totals. It is never estimated.

| Resource | Priced | Not priced (listed with a reason) |
|---|---|---|
| `aws_instance` | Instance-hours for tabled types (current and previous generation: t2, t3, t3a, t4g, m4, m5, m6i, m7i, c4, c5, c6i, r4, r5, r6i, plus m3, c3 and r3 in us-east-1; large to 4xlarge), plus root and `ebs_block_device` volumes when size and type are in the plan | Spot, dedicated/host tenancy, untabled types (GPU, Graviton m/c/r, etc.), root volumes whose size comes from the AMI. **Medium** confidence: the AMI isn't inspected, so Linux with no licence is assumed |
| `aws_ebs_volume` | gp2, gp3 (including IOPS above 3,000 and throughput above 125 MiB/s), io1 (+IOPS), io2 (+tiered IOPS), st1, sc1, magnetic | Size unknown until apply (for example from a snapshot). No `type` set: gp2 assumed (the EC2 API default), medium confidence |
| `aws_db_instance` | MySQL, PostgreSQL and MariaDB instance-hours (Single-AZ and Multi-AZ; db.t2, t3, t4g, m4, m5, m6g, m6i, m7g, r4, r5, r6g, r6i, r7g families), gp2/gp3 storage including gp3 IOPS/throughput above the baseline, io1/io2 storage and IOPS, magnetic | Licence-included and Aurora engines, untabled classes, "Multi-AZ with readable standbys". No `storage_type`: gp3 (or io1 with `iops`) assumed, the RDS API default |
| `aws_nat_gateway` | Hourly charge (public or private) | Data processed per GB is usage-based: shown as a caveat with its rate |
| `aws_cloudwatch_log_group` | | Always usage-based (GB ingested and stored). A retention change is described ("never expire → 30 days: stored-log cost falls") without inventing a figure |
| IAM, security groups, VPC, subnets, routes, launch templates, parameter groups, `random_*`, `null_resource`, etc. | No direct charge: counted as "no cost impact" | |
| Anything else | | "not priced by Sightline yet" |

**Regions.** Taken from the resource's availability zone or ARN, then the provider block for that resource (a constant region, or a root `var.*` with its plan value; aliased providers are followed), then `aws-region`. Local Zone, Wavelength and Outpost placements are refused rather than priced at the parent region's rate. Sensitive or unknown attribute values are never priced or printed.

**Confidence.** *High*: every component comes from a table with no assumption. *Medium*: priced, but with a stated assumption (Linux AMI, API-default storage type). Caveats cover what list prices leave out: CPU-credit surplus on burstable types, backups beyond the free allowance, data transfer, NAT data processing.

**Totals.** The headline is the change for the **priced** resources the PR touches. A warning says how many changed resources are not priced, so the real change may differ. A second line gives the priced monthly cost of everything in the plan before and after; resources that are unpriced on either side are left out of both, so an unpriced replacement never shows up as a saving.

**Not included.** Savings Plans, Reserved Instances, credits, EDP discounts, tax and any usage-based charge. For actual billed cost after merge, use Sightline's cost explorer, and for IaC-agent PRs, the realised-saving verification.

## Price data

- EC2 and EBS: `src/lib/billing/ec2-prices.ts`, re-checked against the public AWS Price List (publication 29 Oct 2026) on 2 Nov 2026 with no differences.
- RDS instance-hours: `src/lib/billing/rds-instance-prices.json`, generated by `scripts/gen-rds-instance-prices.py` from the public AmazonRDS offer files (no credentials needed). A class whose rows disagree is dropped, not guessed.
- NAT gateway, EBS io1/io2 IOPS, RDS io1/io2/magnetic storage and gp3 extras: `src/lib/billing/plan-cost-prices.ts`, with usage types cited.

## Building and testing

- Code: `src/lib/plan-cost/` (pure estimator, renderer, comment upsert, CLI).
- `npm run build:action` regenerates `actions/terraform-plan-cost/dist/index.mjs` (one dependency-free file built with esbuild). A unit test fails if the committed bundle is stale.
- Tests: `src/lib/plan-cost/__tests__/plan-cost.test.ts`, with a real `terraform show -json` create plan (`fixtures/plan-cost/create-eu-west-2.json`, produced with `terraform plan -refresh=false` and fake credentials, so no AWS calls) and a hand-built update/delete/replace plan covering the edge cases. Hosts are mocked; nothing posts to a real PR.
