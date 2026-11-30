# How Sightline compares

Sightline sits between cost dashboards and IaC tooling: it finds savings in what is already running, explains them with evidence, and gives you the cost views and automation hooks to act on them. This page describes focus, not a feature race; each project below is good at what it was built for, and several work well alongside Sightline. Descriptions reflect public documentation as of November 2026. Corrections are welcome by pull request.

| | Sightline Community | OpenCost | Infracost | Komiser | AWS native tools |
|---|---|---|---|---|---|
| Main question it answers | "What are we wasting in AWS right now, how much, and how sure are we?" | "What does each Kubernetes workload cost?" | "What will this IaC change cost?" | "What resources do we have, and what do they cost?" | Varies: Cost Explorer, Trusted Advisor, Compute Optimizer, Budgets |
| Where it runs | Self-hosted, in your account | In your cluster | CLI / CI, plus a hosted service | Self-hosted | AWS console |
| Savings from running resources | Yes: idle and waste checks priced from Cost Explorer, CUR or list prices, with confidence and evidence | No (allocation) | No (pre-deploy estimates) | Inventory-led | Yes, split across several consoles |
| Cost explorer, reports, budgets, anomalies | Yes, with a filter language, virtual tags, showback and unit costs | Kubernetes allocation views | No | Resource cost views | Yes |
| Kubernetes cost | Through OpenCost | Core focus | No | Resource inventory | Split cost allocation for EKS |
| PR cost of Terraform changes | GitHub Action and Terraform provider | No | Core focus | No | No |
| API and MCP for agents | Scoped REST (OpenAPI 3.1) and MCP | REST API | CLI and API | API | AWS APIs |
| Licence | AGPL-3.0-only | Apache-2.0 | Apache-2.0 (CLI) | See project | Proprietary |

**Use them together.** Sightline reads OpenCost for Kubernetes allocation. Infracost and Sightline's plan-cost Action both price Terraform changes before merge; Sightline then tracks what the change actually saved. AWS's own tools remain the source of truth for billing; Sightline reads them rather than replacing them.

**Why accuracy first.** Every saving shows its source (Cost Explorer, CUR, list price or unknown) and confidence. When a resource cannot be priced safely, Sightline says so instead of guessing.
