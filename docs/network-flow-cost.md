# Network flow cost

Sightline splits your AWS data-transfer bill by VPC, subnet, network interface (ENI) and resource. It also splits it by direction: inter-AZ, NAT gateway, internet egress and cross-Region. It does this by joining two things you already have:

1. **The bill.** Data-transfer lines come from CUR 2.0 through Athena when the [CUR backbone](../deploy/in-account/cur/README.md) is connected, and from Cost Explorer (`SERVICE × USAGE_TYPE`) otherwise. This includes `DataTransfer-Regional-Bytes` (inter-AZ), `NatGateway-Bytes`, `DataTransfer-Out-Bytes` (internet) and `<region>-<region>-AWS-Out-Bytes` (inter-Region). If the CUR query fails, Sightline uses Cost Explorer and shows a warning.
2. **Your VPC Flow Logs**, read where they are already delivered:
   - **Athena**: a table over the flow logs in S3. Best at scale. One aggregate query per report, bounded by a partition filter or the `start` column. Unbounded scans are refused.
   - **CloudWatch Logs Insights**: one aggregate query per log format across your log groups.
   - **S3 directly**: reads the delivered `.log.gz` objects for the window. This is for small accounts. Parquet objects are skipped with a warning. It stops after 2,000 objects or 100 MB per object.

Sightline creates no flow logs, tables, buckets or workgroups, and it writes nothing to your account. If a VPC has no flow log, the report says so under **Coverage**. Enabling one is your decision, because flow logs have their own CloudWatch Logs or S3 cost.

Open **AWS → Network flow cost** (`/aws/network`). The demo (`?demo=1`) uses a fixture network.

## How a flow is classified

Each accepted flow record (`REJECT` and `NODATA` are skipped) is grouped by ENI, peer address and flow direction. Sightline then matches it to your topology: ENIs, subnets and their AZs, route tables, NAT gateways, gateway endpoints and the AWS-managed S3/DynamoDB prefix lists.

| Traffic | Billed as | Notes |
| --- | --- | --- |
| Same AZ, private | free | |
| Private, different AZ | inter-AZ, **both** ENIs | Except load balancer ↔ target, PrivateLink interface endpoint, Transit Gateway attachment and RDS ↔ RDS replication, which AWS doesn't charge inter-AZ. |
| Via the subnet's NAT gateway (0.0.0.0/0 → nat-…) | NAT processing in both directions, plus inter-AZ if the NAT is in another AZ, plus internet egress (outbound only) | The NAT's own ENI records are skipped so bytes aren't counted twice. |
| S3 / DynamoDB in the same Region (prefix list), via gateway endpoint or IGW | free | Via a NAT it is NAT processing: see the gateway endpoint opportunity. |
| Public internet via IGW | internet egress (outbound) | Inbound is free. |
| AWS public ranges in another Region | cross-Region (outbound) | |

Flow logs record bytes, not money. So Sightline prices them from the bill, per Region and direction:

`attributed = flow GB × (billed cost ÷ billed GB) × min(1, billed GB ÷ flow GB)`

Attribution never exceeds the bill. Whatever the flows don't explain stays visible as **unattributed**. Examples are VPCs without flow logs, traffic outside VPCs (CloudFront, S3 replication) and sampling gaps. Data-transfer charges for services that don't run in your VPC are listed separately under **Outside VPC**. Amounts are in the bill's currency. Sightline doesn't convert currencies and warns if the bill doesn't match `SIGHTLINE_CURRENCY`.

## Opportunities

Each opportunity is a `CostOpportunity` (check `network.flow-cost`) with a monthly saving, confidence, risk and effort. It is only raised above a minimum saving:

- **Gateway endpoint for S3 / DynamoDB** (confidence 0.85, low risk, minutes; at least 5 a month). Raised when same-Region S3 or DynamoDB traffic crosses a NAT gateway from a route table with no gateway endpoint. The saving is the NAT processing plus the inter-AZ hop it currently pays. Gateway endpoints are free. The recommendation includes the `aws ec2 create-vpc-endpoint` command for the affected route tables. Check bucket policies that rely on `aws:SourceIp`, because they see private addresses after the change.
- **NAT gateway per AZ** (0.6, medium, hours; at least 10 a month after the new NAT's hourly charge). Raised when subnets in one AZ use a NAT in another. The saving is net of one NAT-hour rate × 730, taken from your bill. With no billed NAT hours, no saving is claimed.
- **Inter-AZ chatter** (0.5, medium, days; at least 25 a month). The top ENI pairs exchanging traffic across AZs. The fix is AZ-aware routing or co-location, and it trades against resilience, so it is never presented as free.

Sightline never changes routes or endpoints itself.

## Permissions (opt-in, read-only)

The base Sightline role doesn't include these. Deploy [`deploy/in-account/network-flow`](../deploy/in-account/network-flow/README.md) (CloudFormation or Terraform) to add one managed policy with only:

| Need | Actions | Resource |
| --- | --- | --- |
| Topology (always) | `ec2:DescribeNetworkInterfaces`, `ec2:DescribeSubnets`, `ec2:DescribeRouteTables`, `ec2:DescribeNatGateways`, `ec2:DescribeVpcEndpoints`, `ec2:DescribeFlowLogs`, `ec2:DescribeManagedPrefixLists`, `ec2:GetManagedPrefixListEntries` | `*` (these calls have no resource-level permissions) |
| Logs Insights source | `logs:StartQuery` | your flow-log group pattern only |
| | `logs:GetQueryResults`, `logs:StopQuery` | `*` (query IDs have no ARN) |
| S3 source, or the bucket behind an Athena table | `s3:ListBucket` (with an `s3:prefix` condition), `s3:GetObject` | only `AWSLogs/<this account>/vpcflowlogs/` and the Hive-style equivalent |
| | `s3:GetBucketLocation` | the bucket |
| Athena source | `athena:StartQueryExecution`, `GetQueryExecution`, `GetQueryResults`, `StopQueryExecution`, `GetWorkGroup` | one workgroup |
| | `glue:GetDatabase`, `GetTable`, `GetPartition`, `GetPartitions` | one database and its tables |

The bill side uses permissions you already have: `ce:GetCostAndUsage` (base role) or the CUR policy. For Athena, reuse the `sightline-cur` workgroup so query results go to the bucket the CUR policy already allows. If an EC2 describe call is denied, Sightline still produces a report and lists the missing action as a warning.

## Configure

Go to **AWS → Network flow cost → Flow log source** (admin). It is saved in the AWS setup as `networkFlow`, and `PUT /api/setup/aws` with `{"networkFlow": null}` removes it. In-account deployments can use environment variables instead:

| Variable | Meaning |
| --- | --- |
| `SIGHTLINE_FLOW_LOGS_SOURCE` | `athena`, `logs-insights` or `s3` |
| `SIGHTLINE_FLOW_LOGS_REGION` | Region of the table, log groups or bucket |
| `SIGHTLINE_FLOW_LOGS_DATABASE`, `_TABLE`, `_WORKGROUP` | Athena table and workgroup |
| `SIGHTLINE_FLOW_LOGS_PARTITION` | `none`, `dt-dash` (`dt=2026-11-01`), `dt-slash` (`dt=2026/11/01`), `day-slash` (`day=2026/11/01`) or `ymd` (`year`/`month`/`day` columns) |
| `SIGHTLINE_FLOW_LOGS_LOG_GROUPS` | comma-separated log groups (up to 50) |
| `SIGHTLINE_FLOW_LOGS_BUCKET`, `_PREFIX`, `_HIVE` | S3 delivery bucket, optional prefix, `true` for Hive-style paths |

Custom flow log formats are supported. They need at least `interface-id`, `srcaddr`, `dstaddr` and `bytes`. `flow-direction`, `pkt-srcaddr` and `pkt-dstaddr` make the NAT and direction split more exact.

`GET /api/aws/network-flow?days=1..31` (viewer; `demo=1`, `refresh=1`) returns the report. It is cached for 6 hours. The window ends yesterday (UTC) and defaults to 14 days.

## Limits

- It hasn't been run against a live AWS account yet. Topology, IAM scoping, the S3 source and attribution are tested end to end on Floci (an AWS simulator). The Floci tests for Logs Insights and Athena only cover query submission, because Floci can't run their SQL. The bill side is mocked there, because Floci's Cost Explorer has no data-transfer lines.
- Gateway Load Balancer, Transit Gateway data processing, VPC peering, Direct Connect and Global Accelerator charges aren't classified beyond inter-AZ, internet or cross-Region. They appear as unattributed or as outside VPC.
- Peers outside the scanned Regions are classified by address only. Cross-account peers inside the VPC CIDR count as private.
- ENIs deleted before the report runs (short-lived Lambda or Fargate tasks) show as unknown ENIs, and their bytes stay unattributed.
- Sampling caps: 20,000 Athena aggregates or 10,000 Logs Insights rows (the largest flows). The rest is reported as unattributed.
