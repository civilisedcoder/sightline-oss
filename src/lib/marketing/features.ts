/**
 * Shipped capability copy, not a roadmap. Keep constraints visible.
 * Entries marked `edition: "enterprise"` describe Sightline Enterprise features (see
 * src/lib/licensing/features.ts); keep each on one line: the Community export drops them.
 */
export interface ProductFeature { title: string; body: string; guide: string; edition?: "enterprise" }
export interface ProductShot { file: string; title: string; caption: string; edition?: "enterprise" }

export const PRODUCT_FEATURES: readonly ProductFeature[] = [
 { title: "Billing you can trace", body: "CUR 2.0 through Athena, with Cost Explorer fallback. Multi-region and AWS Organizations scans keep per-account coverage and failures visible.", guide: "user-guide#4-billing-cur-and-cost-explorer" },
 { title: "Savings, with evidence", body: "EC2, EBS, RDS, ECS, EKS, NAT, load balancers and log retention. Monthly value, confidence, risk and effort; unknown prices stay Unknown. Selected security posture checks run alongside.", guide: "user-guide#5-scan-investigate-and-prioritise" },
 { title: "Budgets, anomalies and commitments", body: "Seasonal anomaly detection, scoped monthly budgets and forecasts, RI/Savings Plans coverage and recommendations. Commitment purchases are never automated.", guide: "user-guide#6-cost-explorer-anomalies-budgets-and-commitments" },
 { title: "Allocation without retagging", body: "Ordered virtual tags, historical backfill, shared-cost showback and unit costs from CSV, API or CloudWatch business metrics. Reconciled cent-by-cent; currencies never mixed.", guide: "user-guide#7-allocation-showback-and-unit-costs" },
 { title: "Reports people can use", body: "Saved reports, current-month forecasts with a likely range, dated annotations and folders. Compose dashboards, export PDFs and schedule email with PDF attachments.", guide: "user-guide#8-reports-forecasting-dashboards-and-pdf" },
 { title: "Share a snapshot, not a query", body: "Admin-created, read-only dashboard links expire in 1–90 days and can be refreshed or revoked. Visitors see frozen figures without a login or fresh billing query.", guide: "exports-and-sharing" },
 { title: "Bedrock AI spend, from the bill", body: "Amazon Bedrock costs from CUR or Cost Explorer with CloudWatch token metrics, optional S3 invocation-log enrichment by request metadata and IAM principal, and deterministic model-swap, routing, caching and batch scenarios. Prompt text is never stored.", guide: "user-guide#9-ai-spend-and-llm-provider-usage" },
 { title: "Kubernetes cost and rightsizing", body: "Read-only OpenCost allocation by namespace, workload and label, idle/shared-cost splits, bill reconciliation and CPU/memory request opportunities. No kubeconfig or cluster write role.", guide: "user-guide#10-kubernetes" },
 { title: "Network flow cost, per VPC and ENI", body: "Data-transfer charges from CUR or Cost Explorer, attributed through the VPC Flow Logs you already keep (Athena, CloudWatch Logs Insights or S3) to VPCs, subnets, ENIs and resources by inter-AZ, NAT, internet and cross-Region path. Top talkers, gateway-endpoint and NAT-per-AZ savings; never more than the bill, the rest stays unattributed. Opt-in read-only policy.", guide: "network-flow-cost" },
 { title: "Cost checks before merge", body: "A Terraform PR cost GitHub Action and Bitbucket Pipelines step. Bundled verified prices, one updated comment and explicit Not priced cases. No AWS calls; GBP needs your supplied FX rate.", guide: "terraform-pr-cost" },
 { title: "FinOps-as-code", body: "Scoped public REST API, OpenAPI and MCP read/write tools. A build-local Terraform provider manages reports, virtual tags and budgets. Writes change Sightline configuration, not AWS infrastructure.", guide: "developer-guide#5-public-api-quick-start" },
 { title: "One filter language, everywhere", body: "Write a VQL-style filter such as costs.service IN ('AmazonEC2') AND NOT tags.env = 'prod' once and use it in the cost explorer, reports, budgets, virtual tag rules, the API and Terraform. CUR queries get bound SQL parameters; Cost Explorer gets And/Or/Not filters where it can express them. Errors give the column. No charge-type or cost-category fields yet.", guide: "filter-language" },
 { title: "Access and accountable delivery", body: "Viewer/editor/admin roles, local-user TOTP MFA, encrypted secrets and hash-chained audit. Slack, Teams, email and signed outbound webhooks.", guide: "user-guide#13-access-permissions-and-authentication" },
 { title: "In-account, without a spend cap", body: "Community is AGPL-3.0 free software in your own account. Enterprise is quoted flat per organisation, not a percentage of cloud spend. Hosting and AWS/provider usage charges remain yours.", guide: "user-guide#2-deploy-in-your-own-aws-account" },
];
export const PRODUCT_SHOTS: readonly ProductShot[] = [
 { file: "aws-overview", title: "AWS overview", caption: "Bundled fictional organisation: savings, confidence and coverage." },
 { file: "aws-opportunities", title: "Evidence-led opportunities", caption: "Rank and inspect savings from the bundled sample scan." },
 { file: "ai-spend", title: "AI spend", caption: "Current Bedrock fixture scan, request-log attribution and deterministic scenarios." },
 { file: "cost-explorer", title: "Cost explorer", caption: "Built-in fixture CUR rows; no account or billing API calls." },
 { file: "report-forecast", title: "Reports and forecasts", caption: "Locally saved example report running on built-in demo cost data." },
];
