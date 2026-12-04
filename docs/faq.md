# FAQ

## Is Sightline free?

Sightline Community (the open-source edition) is free under [AGPL-3.0-only](https://www.gnu.org/licenses/agpl-3.0.html), self-hosted, with no cap on tracked spend and no licence key. Running it uses your own compute and AWS API calls (Cost Explorer requests are $0.01 each; Athena bills per query). Enterprise features and a hosted service are sold separately; see [open core](design/open-core.md).

## Can Sightline change anything in my AWS account?

No. The role templates grant read actions only, plus a short list of documented exceptions (assuming roles, and optional KMS and Bedrock use for Sightline's own features). A unit test fails the build if a template ever grants anything else. The full list is in [Permissions](permissions.md). You apply recommendations yourself.

## Does my data leave my environment?

Sightline runs where you deploy it and stores data in your file store or Postgres. There is no telemetry or phone-home. It calls AWS APIs, and only the integrations you configure: an AI provider for explanations (off by default; bring your own key), and notification channels you add. The demo at `/demo` uses bundled fictional data and makes no calls at all.

## Does the AI decide the savings figures?

No. Deterministic code calculates every amount from Cost Explorer, CUR or verified list prices. The optional AI layer only explains stored results in plain English, and its output is checked so it cannot change a figure.

## Which clouds and services are supported?

AWS: idle and wasted resources (EBS volumes and snapshots, Elastic IPs, NAT gateways, load balancers, EC2, RDS, ECS, EKS, CloudWatch Logs and more), Cost Explorer and CUR 2.0 analytics, budgets, anomalies, commitment recommendations, network flow cost, Organizations, and Bedrock AI spend. Kubernetes cost comes through OpenCost. Other providers' bills import as [FOCUS](https://focus.finops.org) CSV. Azure and GCP scanning are not built.

## How do I try it without an AWS account?

Run the [quickstart](quickstart.md), set your admin password on first load and sign in. The [Floci](testing/floci.md) suite runs the scan engine end to end against a local AWS emulator with fake credentials.

## How is it different from OpenCost, Infracost or Komiser?

See the [comparison](comparison.md).

## What is in Enterprise and not here?

Single sign-on (OIDC, SAML), Ask Sightline (natural-language questions), the IaC agent that opens review-only pull requests, AI vendor spend beyond Bedrock, native SaaS cost connectors, gross margin and Jira. Community builds leave that code out entirely; nothing in this repository is time-limited or crippled.

## How do I report a security issue?

Privately, as described in the [security policy](https://github.com/civilisedcoder/sightline-oss/security/policy). Please do not open a public issue.

## Something is wrong. Where do I look?

The [User Guide troubleshooting table](user-guide.md#15-faq-and-troubleshooting) covers login, partial scans, CUR, unknown savings and API errors. If that does not help, open a GitHub issue with the bug template.
