# Changelog

All notable changes to Sightline Community are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/). Container images are published for each release as `ghcr.io/civilisedcoder/sightline:<version>`.

Each release section starts with an **Upgrading** subsection when anything must be done by hand (new required settings, renamed variables, chart value changes, a migration that needs a backup to roll back). The in-app update banner links to the release notes built from this file; the general steps are in [docs/upgrading.md](docs/upgrading.md).

## [Unreleased]

### Upgrading

- Nothing to do by hand. New optional settings: `SIGHTLINE_PRICING_SYNC` (default `on`) and `SIGHTLINE_UPDATE_CHECK` (default on). Air-gapped installs should set both to `off`. Outbound HTTPS to `pricing.us-east-1.amazonaws.com`, `raw.githubusercontent.com` and `api.github.com` is used when they are on.

### Added

- Weekly list-price refresh: AWS EC2, EBS, RDS, EKS, ALB, NAT, CloudWatch Logs and Bedrock prices from the public AWS Price List (streamed, no credentials, no cost) and LLM API prices from a signed Sightline feed, with change guards, stored versions, rollback, **Admin → Pricing data** with **Sync now**, the `pricing` cron job, `npm run pricing:sync` and an optional Helm CronJob. Every scan records the price version it used. [Pricing data](docs/pricing-data.md).
- Version, edition and licence in the sidebar and on a new **About** page, `GET /api/v1/version`, and a weekly release check (GitHub releases for Community; a signed release feed for Enterprise) with an admin banner and upgrade steps. [Upgrading Sightline](docs/upgrading.md), `scripts/upgrade.sh`.
- Helm chart (`charts/sightline`) and plain Kubernetes manifests (`deploy/k8s`) for a non-root install with optional bundled Postgres, `/api/health` probes, IRSA annotations and an `existingSecret`. The chart is linted in CI and published to `oci://ghcr.io/civilisedcoder/charts/sightline` on each tagged release.
- Deploy guides: [Deploy with Docker](docs/deploy-docker.md) and [Deploy on Kubernetes](docs/deploy-kubernetes.md).
- `scripts/e2e/oss-smoke.sh`: end-to-end smoke of the Community image (Docker, Compose, and Helm on kind) against a local Floci AWS emulator — sign-in, connect a read-only role, scan, API and MCP. Never uses a real AWS account.
- `SIGHTLINE_AWS_ENDPOINT_ALLOW_HOSTS` so a container or cluster can reach a loopback emulator on the host (Compose / kind) without opening the override to the public internet.


- Container image (non-root, healthcheck), Docker Compose stack with Postgres and `scripts/quickstart.sh` for a one-command local start.
- `GET /api/health` liveness probe.
- Typed OpenAPI 3.1 contract for the public API (`docs/openapi.json`), checked against the real handlers by a contract test, and an interactive Swagger UI explorer at `/docs/api/explorer`.
- Documentation site (Zensical) built from `docs/`, with quickstart, architecture, permissions, MCP, FAQ and comparison pages.
- Generated AWS permissions page, with a test that fails if a role template grants anything other than reads and documented exceptions.
- Issue and pull request templates, Dependabot, CodeQL, OpenSSF Scorecard and a tag-driven release workflow.

### Included at first release

The first tagged release (planned as 0.1.0) also includes everything in the initial source import: read-only AWS savings and posture scans across regions and AWS Organizations, Cost Explorer and CUR 2.0 analytics, reports, dashboards, budgets, anomalies, commitments, network flow cost, Kubernetes via OpenCost, virtual tags, showback, unit costs, FOCUS CSV providers, Bedrock AI spend, the filter language, the public API, the MCP server, the Terraform provider and the plan-cost GitHub Action.

[Unreleased]: https://github.com/civilisedcoder/sightline-oss/commits/main
