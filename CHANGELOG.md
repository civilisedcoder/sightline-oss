# Changelog

All notable changes to Sightline Community are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/). Container images are published for each release as `ghcr.io/civilisedcoder/sightline:<version>`.

## [Unreleased]

### Added

- Container image (non-root, healthcheck), Docker Compose stack with Postgres and `scripts/quickstart.sh` for a one-command local start.
- `GET /api/health` liveness probe.
- Typed OpenAPI 3.1 contract for the public API (`docs/openapi.json`), checked against the real handlers by a contract test, and an interactive Swagger UI explorer at `/docs/api/explorer`.
- Documentation site (Zensical) built from `docs/`, with quickstart, architecture, permissions, MCP, FAQ and comparison pages.
- Generated AWS permissions page, with a test that fails if a role template grants anything other than reads and documented exceptions.
- Issue and pull request templates, Dependabot, CodeQL, OpenSSF Scorecard and a tag-driven release workflow.

### Included at first release

The first tagged release (planned as 0.1.0) also includes everything in the initial source import: read-only AWS savings and posture scans across regions and AWS Organizations, Cost Explorer and CUR 2.0 analytics, reports, dashboards, budgets, anomalies, commitments, network flow cost, Kubernetes via OpenCost, virtual tags, showback, unit costs, FOCUS CSV providers, Bedrock AI spend, the filter language, the public API, the MCP server, the Terraform provider and the plan-cost GitHub Action.

[Unreleased]: https://github.com/civilisedcoder/sightline-oss/commits/main
