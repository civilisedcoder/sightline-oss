# In-account deploy packages

| Path | Purpose |
|------|---------|
| `cloudformation/sightline-scanner.yaml` | CFN template: read-only scanner IAM role (optional `OrgMemberRoleName` adds AWS Organizations scanning) |
| `cloudformation/sightline-member-role.yaml` | CFN template (StackSet friendly): read-only member role `SightlineReadOnly` for org scans |
| `terraform/` | Equivalent Terraform module skeleton (optional `org_member_role_name`) |
| `terraform/member-role/` | Terraform member role for org scans |

**SaaS** = customer creates a role that trusts Sightline’s scanner principal with `sts:ExternalId`; Sightline calls `sts:AssumeRole` then scans.

**In-account** = customer deploys this stack; Sightline runs *inside* their account with the local role (`credentialMode=in-account` / `local`). Findings never leave their environment via a third-party account.

## One-command deploy (CloudFormation)

Replace `TrustedPrincipalArn` with the role/user that will run Sightline (SSO role, CI role, or EC2/ECS task role):

```bash
export TRUSTED_PRINCIPAL_ARN=arn:aws:iam::ACCOUNT:role/YourRunnerRole
export AWS_REGION=us-east-1

aws cloudformation deploy \
  --stack-name sightline-in-account \
  --template-file deploy/in-account/cloudformation/sightline-scanner.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides TrustedPrincipalArn="$TRUSTED_PRINCIPAL_ARN"
```

Terraform equivalent:

```bash
cd deploy/in-account/terraform
terraform init
terraform apply -var="trusted_principal_arn=$TRUSTED_PRINCIPAL_ARN"
```

## Smoke scan

After the role is assumable (or attached) as ambient credentials for the Sightline process:

```bash
# From repo root — fixture mode proves the app builds/runs without AWS
export SIGHTLINE_API_SECRET=$(openssl rand -hex 32)
npm install && npm run build
npm run start &
sleep 2
curl -s -X POST http://localhost:3000/api/scan \
  -H "Authorization: Bearer $SIGHTLINE_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"credentialMode":"in-account","forceFixtures":true}' | head -c 400
echo

# Live smoke (requires AWS creds for the in-account scanner role)
curl -s -X POST http://localhost:3000/api/scan \
  -H "Authorization: Bearer $SIGHTLINE_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"credentialMode":"in-account","regions":["eu-west-1","us-east-1"]}' | head -c 800
echo
```

Scans are multi-region: pass `regions` (array, comma list or `"all"`), or set `SIGHTLINE_REGIONS`; otherwise Sightline discovers enabled regions with `ec2:DescribeRegions`. Global services (IAM, S3 listing, Cost Explorer) run once per scan.

Expected live checks: security (IAM Access Analyzer, S3 Public Access Block, IAM root MFA / unused access keys) plus cost (unattached EBS volumes / old snapshots, unassociated Elastic IPs, idle NAT gateways, idle Application Load Balancers) — all read-only. Without credentials, the API returns fixture findings so the UI still works. APIs require `SIGHTLINE_API_SECRET` (Bearer or `x-sightline-secret`).

## AWS Organizations (multi-account)

Run Sightline in the management (or delegated-admin) account and scan every
ACTIVE member account. See [`docs/organizations.md`](../../docs/organizations.md).

1. Deploy the scanner stack in the management / delegated-admin account with
   `OrgMemberRoleName=SightlineReadOnly` (Terraform: `-var=org_member_role_name=SightlineReadOnly`).
   This adds read-only `organizations:DescribeOrganization` / `ListAccounts` /
   `ListAccountsForParent` / `ListChildren` and `sts:AssumeRole` on
   `arn:aws:iam::*:role/SightlineReadOnly`, limited to the same org
   (`aws:ResourceOrgID = ${aws:PrincipalOrgID}`).
2. Deploy `cloudformation/sightline-member-role.yaml` to member accounts with a
   service-managed StackSet, with `TrustedOrgRoleArn` = the `ScannerRoleArn` output and an External ID
   (≥ 8 chars, generate it, never commit it):

```bash
aws cloudformation create-stack-set \
  --stack-set-name sightline-member-role \
  --template-body file://deploy/in-account/cloudformation/sightline-member-role.yaml \
  --permission-model SERVICE_MANAGED \
  --auto-deployment Enabled=true,RetainStacksOnAccountRemoval=false \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameters ParameterKey=TrustedOrgRoleArn,ParameterValue="$SCANNER_ROLE_ARN" \
               ParameterKey=ExternalId,ParameterValue="$EXTERNAL_ID"

aws cloudformation create-stack-instances \
  --stack-set-name sightline-member-role \
  --deployment-targets OrganizationalUnitIds=ou-xxxx-xxxxxxxx \
  --regions us-east-1
```

3. Scan (ambient management-account credentials; member roles assumed with the External ID):

```bash
curl -s -X POST http://localhost:3000/api/scan \
  -H "Authorization: Bearer $SIGHTLINE_API_SECRET" \
  -H 'content-type: application/json' \
  -d "{\"credentialMode\":\"in-account\",\"scope\":\"organization\",\"externalId\":\"$EXTERNAL_ID\",\"regions\":[\"eu-west-1\",\"us-east-1\"]}" | head -c 800

# Fixture org (3 accounts, one failing AssumeRole, 2 regions) without AWS:
curl -s -X POST http://localhost:3000/api/scan \
  -H "Authorization: Bearer $SIGHTLINE_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"scope":"organization","forceFixtures":true}' | head -c 800
```

Optional filters: `accounts`, `includeAccounts`, `excludeAccounts`, `ouIds`,
`memberRoleName`. Account parallelism: `SIGHTLINE_ACCOUNT_CONCURRENCY` (default 3, max 10).
A member account whose AssumeRole fails is reported as an `account-error-<acct>`
finding and never fails the scan.

## Permissions (read-only)

- Access Analyzer: `ListAnalyzers`, `ListFindings`, `GetAnalyzer`, `GetFinding`
- S3: `ListAllMyBuckets`, `GetBucketPublicAccessBlock`, `GetBucketLocation`
- IAM: `GetAccountSummary`, `ListUsers`, `ListAccessKeys`, `GetAccessKeyLastUsed`
- EC2 (cost): `DescribeVolumes`, `DescribeSnapshots`, `DescribeAddresses`, `DescribeNatGateways`
- ELBv2 (cost): `DescribeLoadBalancers`, `DescribeTargetGroups`, `DescribeTargetHealth`
- CloudWatch (cost): `GetMetricData` (batched, up to 500 metric queries per call)
- EC2 (multi-region): `DescribeRegions` (discover enabled regions when no explicit list is given)
- Cost Explorer: `GetCostAndUsage`, `GetCostAndUsageWithResources`
- STS: `GetCallerIdentity`

Org scanning additionally (management / delegated-admin role only, when enabled):

- Organizations: `DescribeOrganization`, `ListAccounts`, `ListAccountsForParent`, `ListChildren`
- STS: `AssumeRole` on `arn:aws:iam::*:role/<OrgMemberRoleName>` with `aws:ResourceOrgID = ${aws:PrincipalOrgID}`
