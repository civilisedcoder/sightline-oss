# AWS permissions (least privilege)

Sightline scans are read-only. This page is generated from the role templates in `deploy/` (`npm run permissions-doc`), so it lists exactly what they grant. A unit test fails the build if a template ever grants an action that is not a read (`Describe*`, `List*`, `Get*`, `View*`, …) or one of the exceptions below.

Review the template before you deploy it. Optional statements are added only when you set their parameter; the lists below include them.

## Exceptions to read-only

| Action | Why |
|---|---|
| `sts:AssumeRole` | Trust policies, and organization scans chaining into member accounts (same organization, External ID). |
| `bedrock:InvokeModel` | Only when you set BedrockModelId for the optional AI explainer, and only on that model. It explains results; it never calculates them. |
| `kms:GenerateDataKey` | Only when you set SecretsKmsKeyArn: envelope-encrypts Sightline's own stored secrets with your key (encryption-context condition). |
| `kms:Decrypt` | Same key and condition as above, to read those secrets back. |

No template grants a write to EC2, S3, RDS, IAM, Organizations, Cost Explorer or any other service you run. Recommendations are applied by you (or, in Sightline Enterprise, proposed as review-only pull requests in your IaC repository).

Cost Explorer API requests are billed by AWS ($0.01 each); a scan makes a small, bounded number of them.

## Read-only connection role (AssumeRole)

The role Sightline assumes in your account, with an External ID, for AWS scans, Cost Explorer and optional Bedrock spend. Template: [`deploy/customer-role/sightline-read-only-role.yaml`](../deploy/customer-role/sightline-read-only-role.yaml).

| Service | Actions |
|---|---|
| `access-analyzer` | `GetAnalyzer`, `ListAnalyzers`, `ListFindings` |
| `bedrock` | `GetInferenceProfile`, `GetModelInvocationLoggingConfiguration`, `ListFoundationModels`, `ListInferenceProfiles`, `ListTagsForResource` |
| `budgets` | `ViewBudget` |
| `ce` | `GetAnomalies`, `GetAnomalyMonitors`, `GetCostAndUsage`, `GetCostAndUsageWithResources`, `GetDimensionValues`, `GetReservationCoverage`, `GetReservationPurchaseRecommendation`, `GetReservationUtilization`, `GetSavingsPlansCoverage`, `GetSavingsPlansPurchaseRecommendation`, `GetSavingsPlansUtilization` |
| `cloudwatch` | `GetMetricData`, `ListMetrics` |
| `ec2` | `DescribeAddresses`, `DescribeInstances`, `DescribeNatGateways`, `DescribeRegions`, `DescribeSnapshots`, `DescribeVolumes` |
| `ecs` | `DescribeClusters`, `DescribeServices`, `ListClusters`, `ListServices`, `ListTagsForResource` |
| `eks` | `DescribeCluster`, `DescribeClusterVersions`, `DescribeNodegroup`, `ListClusters`, `ListFargateProfiles`, `ListNodegroups` |
| `elasticloadbalancing` | `DescribeLoadBalancers`, `DescribeTargetGroups`, `DescribeTargetHealth` |
| `iam` | `GetAccessKeyLastUsed`, `GetAccountSummary`, `ListAccessKeys`, `ListUsers` |
| `logs` | `DescribeLogGroups`, `ListTagsForResource` |
| `rds` | `DescribeDBInstances`, `DescribeDBSnapshots` |
| `s3` | `GetBucketLocation`, `GetBucketPublicAccessBlock`, `GetObject`, `ListAllMyBuckets`, `ListBucket` |
| `sts` | `AssumeRole`, `GetCallerIdentity` |

## In-account scanner role

The role Sightline uses when it runs inside your account (credential mode in-account). Optional features add their statements only when you set their parameter. Template: [`deploy/in-account/cloudformation/sightline-scanner.yaml`](../deploy/in-account/cloudformation/sightline-scanner.yaml).

| Service | Actions |
|---|---|
| `access-analyzer` | `GetAnalyzer`, `GetFinding`, `ListAnalyzers`, `ListFindings` |
| `bedrock` | `GetInferenceProfile`, `GetModelInvocationLoggingConfiguration`, `InvokeModel`, `ListFoundationModels`, `ListInferenceProfiles`, `ListTagsForResource` |
| `budgets` | `ViewBudget` |
| `ce` | `GetAnomalies`, `GetAnomalyMonitors`, `GetCostAndUsage`, `GetCostAndUsageWithResources`, `GetDimensionValues`, `GetReservationCoverage`, `GetReservationPurchaseRecommendation`, `GetReservationUtilization`, `GetSavingsPlansCoverage`, `GetSavingsPlansPurchaseRecommendation`, `GetSavingsPlansUtilization` |
| `cloudwatch` | `GetMetricData`, `ListMetrics` |
| `ec2` | `DescribeAddresses`, `DescribeInstances`, `DescribeNatGateways`, `DescribeRegions`, `DescribeSnapshots`, `DescribeVolumes` |
| `ecs` | `DescribeClusters`, `DescribeServices`, `ListClusters`, `ListServices`, `ListTagsForResource` |
| `eks` | `DescribeCluster`, `DescribeClusterVersions`, `DescribeNodegroup`, `ListClusters`, `ListFargateProfiles`, `ListNodegroups` |
| `elasticloadbalancing` | `DescribeLoadBalancers`, `DescribeTargetGroups`, `DescribeTargetHealth` |
| `iam` | `GetAccessKeyLastUsed`, `GetAccountSummary`, `ListAccessKeys`, `ListUsers` |
| `kms` | `Decrypt`, `GenerateDataKey` |
| `logs` | `DescribeLogGroups`, `ListTagsForResource` |
| `organizations` | `DescribeOrganization`, `ListAccounts`, `ListAccountsForParent`, `ListChildren` |
| `rds` | `DescribeDBInstances`, `DescribeDBSnapshots` |
| `s3` | `GetBucketLocation`, `GetBucketPublicAccessBlock`, `GetObject`, `ListAllMyBuckets`, `ListBucket` |
| `sts` | `AssumeRole`, `GetCallerIdentity` |

## Organization member role

Deployed into member accounts so an organization scan can chain into them (trusts the scanner role, same External ID). Template: [`deploy/in-account/cloudformation/sightline-member-role.yaml`](../deploy/in-account/cloudformation/sightline-member-role.yaml).

| Service | Actions |
|---|---|
| `access-analyzer` | `GetAnalyzer`, `GetFinding`, `ListAnalyzers`, `ListFindings` |
| `bedrock` | `GetInferenceProfile`, `GetModelInvocationLoggingConfiguration`, `ListFoundationModels`, `ListInferenceProfiles`, `ListTagsForResource` |
| `budgets` | `ViewBudget` |
| `ce` | `GetAnomalies`, `GetAnomalyMonitors`, `GetCostAndUsage`, `GetCostAndUsageWithResources`, `GetDimensionValues`, `GetReservationCoverage`, `GetReservationPurchaseRecommendation`, `GetReservationUtilization`, `GetSavingsPlansCoverage`, `GetSavingsPlansPurchaseRecommendation`, `GetSavingsPlansUtilization` |
| `cloudwatch` | `GetMetricData`, `ListMetrics` |
| `ec2` | `DescribeAddresses`, `DescribeInstances`, `DescribeNatGateways`, `DescribeRegions`, `DescribeSnapshots`, `DescribeVolumes` |
| `ecs` | `DescribeClusters`, `DescribeServices`, `ListClusters`, `ListServices`, `ListTagsForResource` |
| `eks` | `DescribeCluster`, `DescribeClusterVersions`, `DescribeNodegroup`, `ListClusters`, `ListFargateProfiles`, `ListNodegroups` |
| `elasticloadbalancing` | `DescribeLoadBalancers`, `DescribeTargetGroups`, `DescribeTargetHealth` |
| `iam` | `GetAccessKeyLastUsed`, `GetAccountSummary`, `ListAccessKeys`, `ListUsers` |
| `logs` | `DescribeLogGroups`, `ListTagsForResource` |
| `rds` | `DescribeDBInstances`, `DescribeDBSnapshots` |
| `s3` | `GetBucketLocation`, `GetBucketPublicAccessBlock`, `GetObject`, `ListAllMyBuckets`, `ListBucket` |
| `sts` | `AssumeRole`, `GetCallerIdentity` |

## Bedrock spend role (LLM module)

A dedicated read-only role for the LLM module when you do not want to reuse the AWS connection role. Template: [`deploy/llm-bedrock-role/sightline-bedrock-read-only-role.yaml`](../deploy/llm-bedrock-role/sightline-bedrock-read-only-role.yaml).

| Service | Actions |
|---|---|
| `bedrock` | `GetInferenceProfile`, `GetModelInvocationLoggingConfiguration`, `ListFoundationModels`, `ListInferenceProfiles`, `ListTagsForResource` |
| `ce` | `GetCostAndUsage`, `GetDimensionValues` |
| `cloudwatch` | `GetMetricData`, `ListMetrics` |
| `s3` | `GetObject`, `ListBucket` |
| `sts` | `AssumeRole`, `GetCallerIdentity` |

## IaC agent plan role (Sightline Enterprise, optional)

Lets the IaC agent run `terraform plan -lock=false` for one Terraform root. Uses the AWS-managed ReadOnlyAccess policy (also applied as a session policy) plus read access to the state bucket; no apply and no state-lock writes. Template: [`deploy/customer-role/sightline-plan-read-only-role.yaml`](../deploy/customer-role/sightline-plan-read-only-role.yaml).

AWS-managed policies: `ReadOnlyAccess`. Inline actions:

| Service | Actions |
|---|---|
| `s3` | `GetObject`, `ListBucket` |
| `sts` | `AssumeRole` |
