# Network flow cost permissions (opt-in)

This adds one **read-only** managed policy to the Sightline role. With it, Sightline can read VPC topology and the VPC Flow Logs you already deliver, then attribute data-transfer spend to VPCs, subnets, ENIs and resources. It creates nothing else: no flow logs, buckets, tables or workgroups. See [Network flow cost](../../../docs/network-flow-cost.md) for what is read and how the cost is attributed.

Deploy it in each account and Region whose flow logs Sightline should read. Only set the parameters for the source you use. Empty parameters grant nothing.

## CloudFormation

```bash
aws cloudformation deploy \
  --template-file cloudformation/sightline-network-flow.yaml \
  --stack-name sightline-network-flow \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides \
    SightlineRoleName=SightlineReadOnly \
    FlowLogBucket=my-flow-log-bucket          # S3 or Athena source
    # FlowLogGroupPattern='/vpc/flow-logs*'    # Logs Insights source
    # AthenaWorkgroup=sightline-cur FlowLogGlueDatabase=vpc_flow_logs   # Athena source
```

## Terraform

```hcl
module "sightline_network_flow" {
  source                 = "./terraform"
  sightline_role_name    = "SightlineReadOnly"
  flow_log_bucket        = "my-flow-log-bucket"
  # flow_log_group_pattern = "/vpc/flow-logs*"
  # athena_workgroup       = "sightline-cur"
  # flow_log_glue_database = "vpc_flow_logs"
}
```

## What the policy allows

- `ec2:Describe{NetworkInterfaces,Subnets,RouteTables,NatGateways,VpcEndpoints,FlowLogs,ManagedPrefixLists}` and `ec2:GetManagedPrefixListEntries` on `*`. These calls have no resource-level permissions.
- Logs Insights source:
  - `logs:StartQuery` on your log-group pattern only.
  - `logs:GetQueryResults` and `logs:StopQuery` on `*`.
- S3 source, or the bucket behind an Athena table:
  - `s3:ListBucket` limited by `s3:prefix`, and `s3:GetObject`. Both apply only under `AWSLogs/<this account>/vpcflowlogs/` (or the Hive-style `AWSLogs/aws-account-id=<id>/aws-service=vpcflowlogs/`).
  - `s3:GetBucketLocation` on the bucket.
- Athena source:
  - Query actions on one workgroup.
  - Glue read on one database.
  - Reuse the CUR stack's `sightline-cur` workgroup, whose results bucket is already writable by the CUR policy.

The Floci suite (`npm run test:floci`) applies the same statements to a simulated role. It checks that topology and this account's flow-log objects are readable, and that other accounts' prefixes, other keys and a role without the policy are denied.
