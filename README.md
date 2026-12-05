<div align="center">

<img src="src/app/icon.svg" alt="" width="72" height="72">

# Sightline

**Open-source AI FinOps for AWS.** Find real monthly savings in what is already running, with evidence and confidence, using read-only access.

[![CI](https://github.com/civilisedcoder/sightline-oss/actions/workflows/ci.yml/badge.svg)](https://github.com/civilisedcoder/sightline-oss/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/civilisedcoder/sightline-oss?sort=semver)](https://github.com/civilisedcoder/sightline-oss/releases)
[![OpenAPI 3.1](https://img.shields.io/badge/OpenAPI-3.1-6BA539.svg)](docs/openapi.json)
[![GitHub stars](https://img.shields.io/github/stars/civilisedcoder/sightline-oss?style=social)](https://github.com/civilisedcoder/sightline-oss/stargazers)

[Quickstart](docs/quickstart.md) · [Docs](https://civilisedcoder.github.io/sightline-oss/) · [API explorer](https://civilisedcoder.github.io/sightline-oss/api-explorer/) · [Roadmap](ROADMAP.md) · [Discussions](https://github.com/civilisedcoder/sightline-oss/discussions)

</div>

![Sightline AWS overview on sample data](public/screenshots/aws-overview.webp)

## Why Sightline

Cloud cost tools tend to show you charts, or a list of "recommendations" with a number nobody trusts. Sightline is built the other way round:

- **Accuracy first.** Every saving shows where its price came from (Cost Explorer, CUR 2.0, or a verified list price) and how confident it is. If a resource cannot be priced safely, Sightline says *unknown* instead of guessing.
- **Read-only by construction.** The IAM role templates grant reads only; a test fails the build if one ever grants anything else. [See every permission](docs/permissions.md).
- **Runs in your account.** Self-hosted: one container, Docker Compose, or a Helm chart. File storage or Postgres. No telemetry, no data leaves your environment unless you add an integration.
- **AI explains, code calculates.** Bring your own model (Bedrock, OpenAI-compatible, OpenRouter) to explain results in plain English. It never touches a figure.
- **Built for automation.** A scoped REST API with an OpenAPI 3.1 contract, an MCP server for AI assistants, a Terraform provider and a PR cost GitHub Action.

## Quickstart

Try it on sample data in about two minutes. You need Docker.

```sh
git clone https://github.com/civilisedcoder/sightline-oss.git sightline && cd sightline
./scripts/quickstart.sh
```

Open **http://localhost:3000/demo** (no sign-in, no AWS calls). When you are ready, sign in at `/login` with the generated admin secret and connect an account with the [read-only role](deploy/customer-role/sightline-read-only-role.yaml). Full walkthrough: [docs/quickstart.md](docs/quickstart.md). [Docker](docs/deploy-docker.md) · [Kubernetes (Helm)](docs/deploy-kubernetes.md) · [Upgrading](docs/upgrading.md).

Sightline shows its version and edition in the sidebar and tells admins when a new release is out (a plain weekly check of GitHub releases; nothing about your install is sent). List prices refresh weekly from the public AWS Price List without waiting for a release: [Pricing data](docs/pricing-data.md).

<details>
<summary>Single container, or no Docker</summary>

```sh
docker build -t sightline .
docker run --rm -p 3000:3000 -e SIGHTLINE_API_SECRET="$(openssl rand -hex 32)" sightline
```

```sh
npm ci && SIGHTLINE_API_SECRET="$(openssl rand -hex 32)" npm run dev
```

Kubernetes (Helm, or plain manifests):

```sh
kubectl create namespace sightline
./scripts/k8s/make-secret.sh | kubectl apply -f -
helm upgrade --install sightline charts/sightline -n sightline --set existingSecret=sightline
kubectl -n sightline port-forward svc/sightline 3000:3000
```

</details>

## Features

| | |
|---|---|
| **Savings** | Idle and wasted resources across EC2, EBS, Elastic IPs, NAT gateways, load balancers, RDS, ECS, EKS, CloudWatch Logs and more; ranked by monthly value with confidence, risk and effort |
| **Coverage** | Every enabled region of an account, or every account of an AWS Organization, with per-account and per-region status |
| **Cost explorer** | Cost Explorer and CUR 2.0 (Athena) analytics, a [filter language](docs/filter-language.md), saved reports, forecasts, dashboards, PDF export and share links |
| **Control** | Budgets, anomaly alerts, commitment (Savings Plans / RI) recommendations, notifications to Slack, Teams, email and webhooks |
| **Allocation** | Virtual tags, showback, unit costs, FOCUS CSV imports for other providers, Kubernetes cost through OpenCost |
| **Network** | Data-transfer cost from VPC Flow Logs and CUR, with attribution capped at the bill |
| **AI spend** | Amazon Bedrock spend by model, with model-swap opportunities |
| **Security posture** | Root MFA, unused access keys, S3 Public Access Block and IAM Access Analyzer findings |
| **FinOps-as-code** | [REST API](docs/api-reference.md) ([OpenAPI](docs/openapi.json)), [MCP server](docs/mcp.md), [Terraform provider](docs/terraform-provider.md), [PR cost Action](docs/terraform-pr-cost.md) |

## How it works

Sightline assumes a read-only role (or uses its own role when it runs in your account), scans accounts and regions in parallel with failures isolated, and prices each finding with deterministic code. Results go to your store and are served to the web app, the API and the MCP server. [Architecture](docs/architecture.md) · [Developer Guide](docs/developer-guide.md) · [How it compares](docs/comparison.md)

## Editions

This repository is **Sightline Community**: the complete AWS product under [AGPL-3.0-only](LICENSE), with no licence key and no cap on tracked spend. **Sightline Enterprise** adds single sign-on, Ask Sightline, the IaC agent that opens review-only pull requests, AI vendor spend beyond Bedrock, native SaaS cost connectors, gross margin and Jira, hosted or self-hosted through [SignalCost](https://signalcost.com). Enterprise code is not in this repository. [How the editions fit together](docs/design/open-core.md).

## Community

- **Questions and ideas:** [GitHub Discussions](https://github.com/civilisedcoder/sightline-oss/discussions)
- **Bugs and feature requests:** [issues](https://github.com/civilisedcoder/sightline-oss/issues/new/choose)
- **Contributing:** read [CONTRIBUTING.md](CONTRIBUTING.md); look for [good first issues](https://github.com/civilisedcoder/sightline-oss/labels/good%20first%20issue). Every commit needs a DCO sign-off (`git commit -s`).
- **Security:** report privately as described in [SECURITY.md](SECURITY.md)
- **Changes:** [CHANGELOG.md](CHANGELOG.md) · [ROADMAP.md](ROADMAP.md)

If Sightline saves you money, a star helps other people find it.

## Licence

[AGPL-3.0-only](LICENSE). See [LICENSING.md](LICENSING.md). The Sightline name and logo: [TRADEMARK.md](TRADEMARK.md). Technical reference for the scan model, regions and storage: [docs/reference.md](docs/reference.md).
