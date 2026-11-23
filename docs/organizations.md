# AWS Organizations / multi-account scans

One scan can cover many member accounts of an AWS Organization, each across its
regions, producing **one ScanRun** with per-account and per-account-per-region
status. Everything stays **read-only** and least privilege.

## How it works

```
Sightline ──AssumeRole(ExternalId)──▶ org role (management or delegated-admin account)
                                        │ organizations:ListAccounts (ACTIVE only, paginated)
                                        │ ce:GetCostAndUsage GroupBy LINKED_ACCOUNT (payer)
                                        └─AssumeRole(ExternalId, chained)──▶ arn:aws:iam::<acct>:role/SightlineReadOnly
                                                                             └─ existing multi-region scan (global checks once per account)
```

1. **Org session** — the connection's `roleArn` is the management (payer) or
   delegated-admin role, assumed with the connection's External ID (SaaS), or
   ambient credentials when Sightline runs in the management account
   (`credentialMode=in-account` + `scope=organization`).
2. **Discovery** — `organizations:ListAccounts` (every page), `ACTIVE` accounts
   only (`State`, falling back to the deprecated `Status`). Optional filters:
   - `includeAccounts` — only these accounts
   - `excludeAccounts` — never these accounts (request + connection lists are merged)
   - `ouIds` — only accounts under these OUs / roots, nested OUs included
     (`ListChildren` + `ListAccountsForParent`)
   - request `accounts` — explicit list; ids that are not ACTIVE members are
     reported as failed accounts, not scanned. If discovery is denied, explicit
     ids are scanned as given (with a warning).
3. **Per account** (bounded by `SIGHTLINE_ACCOUNT_CONCURRENCY`, default 3, max 10):
   chained `sts:AssumeRole` into `arn:<partition>:iam::<acct>:role/<memberRoleName>`
   with the **same External ID**, region resolution (request / `SIGHTLINE_REGIONS`
   / `ec2:DescribeRegions` per account), then the existing multi-region runner.
   Region concurrency inside each account is reduced so that
   `accounts × regions in flight ≤ 12`.
4. **Failure isolation** — an account whose AssumeRole is denied (or that is not
   in the org, or hits an unexpected error) is recorded as `failed` in
   `scanRun.accounts[]` and emits one `account-error-<acct>` info finding. It
   never fails the scan. Run status: `succeeded` (all accounts ok), `failed`
   (every account failed or none selected), otherwise `partial`.
5. **Cost Explorer** — one payer-level `GetCostAndUsage` grouped by
   `LINKED_ACCOUNT` (paginated) + `GetCostAndUsageWithResources` by
   `RESOURCE_ID`. If the payer query is denied, or the org role is not the
   payer (it only sees its own account), Sightline falls back to per-account CE
   queries with the member sessions. Spend is never invented: accounts whose
   spend is unknown (e.g. AssumeRole failed and the payer query is unavailable)
   have no `monthlySpend`. Savings use the same deterministic per-resource
   attribution / unit estimates as single-account scans.
   `scanRun.organization.billingSource` = `payer-linked-account` | `per-account` | `mixed` | `fixture`.

Finding ids in org scans are suffixed with the account id
(`<id>-<accountId>`) so they stay unique and stable across accounts. Every
`Finding` and `CostOpportunity.resource` carries `accountId` and `accountName`.

## IAM

| Where | What | File |
|-------|------|------|
| Management / delegated-admin account | Org role: `organizations:DescribeOrganization`, `organizations:ListAccounts` (+ `ListAccountsForParent`, `ListChildren` for OU filters), `sts:AssumeRole` on `arn:aws:iam::*:role/SightlineReadOnly` limited to the same org (`aws:ResourceOrgID = ${aws:PrincipalOrgID}`), payer `ce:GetCostAndUsage*` | `docs/org-account-policy.json` |
| Every member account | Member role `SightlineReadOnly`: same read-only scan policy as single-account, trusting the org role with the External ID | `deploy/in-account/cloudformation/sightline-member-role.yaml` (StackSet), `deploy/in-account/terraform/member-role/`, `docs/org-member-trust-policy.json` |

For SaaS, the org role's own trust policy is the usual
`docs/saas-customer-trust-policy.json` (Sightline scanner principal + External ID).
For in-account deployments, set `OrgMemberRoleName` on
`deploy/in-account/cloudformation/sightline-scanner.yaml` (or
`org_member_role_name` in Terraform) to add the org statements to the scanner role.

Role chaining caps member sessions at 1 hour; scans assume a fresh session per run.

### Deploying the member role with a StackSet

Service-managed StackSets deploy to every account in the target OUs (but not
the management account — deploy the stack there separately or exclude it):

```bash
aws cloudformation create-stack-set \
  --stack-set-name sightline-member-role \
  --template-body file://deploy/in-account/cloudformation/sightline-member-role.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --permission-model SERVICE_MANAGED \
  --auto-deployment Enabled=true,RetainStacksOnAccountRemoval=false \
  --parameters ParameterKey=TrustedOrgRoleArn,ParameterValue=arn:aws:iam::MANAGEMENT_ACCOUNT_ID:role/SightlineOrgScanner \
               ParameterKey=ExternalId,ParameterValue="$EXTERNAL_ID"

aws cloudformation create-stack-instances \
  --stack-set-name sightline-member-role \
  --deployment-targets OrganizationalUnitIds=r-xxxx \
  --regions us-east-1
```

(IAM is global: deploy the stack instance in **one** region only.)

## API

```bash
# Save an org connection (validates DescribeOrganization + ListAccounts, read-only)
curl -s -X POST localhost:3000/api/connect -H "Authorization: Bearer $SIGHTLINE_API_SECRET" \
  -H 'content-type: application/json' -d '{
    "kind": "organization",
    "roleArn": "arn:aws:iam::MANAGEMENT_ACCOUNT_ID:role/SightlineOrgScanner",
    "externalId": "…", "region": "eu-west-1",
    "memberRoleName": "SightlineReadOnly",
    "excludeAccounts": ["444444444444"]
  }'

# Scan (an active org connection makes scope=organization the default)
curl -s -X POST localhost:3000/api/scan -H "Authorization: Bearer $SIGHTLINE_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"regions":["eu-west-1","us-east-1"],"accounts":["111111111111","222222222222"]}'

# Fixture demo without AWS credentials (3 member accounts, 2 regions, one failing AssumeRole)
curl -s -X POST localhost:3000/api/scan -H "Authorization: Bearer $SIGHTLINE_API_SECRET" \
  -H 'content-type: application/json' -d '{"forceFixtures":true,"scope":"organization"}'
```

Scan body options: `scope` (`account` | `organization`), `accounts`,
`includeAccounts`, `excludeAccounts`, `ouIds`, `memberRoleName`,
`accountConcurrency`. Invalid account / OU ids or role names return HTTP 400.
`GET /api/scan` and `GET /api/scan/export` accept `?scope=organization&accounts=…`.

## Results

- `ScanResult.scope`, `ScanResult.accounts[]` (`{ accountId, accountName? }`)
- `costSummary.byAccount[]` — `{ accountId, accountName?, opportunityCount, potentialMonthlySaving, highConfidenceMonthlySaving, monthlySpend? }` alongside `byRegion`
- `scanRun.accounts[]` — per account: status, member role ARN, regions, per-region statuses, global checks, counts, errors, duration, savings, spend
- `scanRun.regionStatuses[]` — every account × region pair (each with `accountId`)
- `scanRun.organization` — organization id, management account, member role, account source, discovered/selected counts, filters, warnings, billing source
- `scanRun.counts.accountsSucceeded / accountsPartial / accountsFailed`

Single-account connections and scans are unchanged (stored records keep the
same shape; `scope` is `"account"` and `scanRun.accounts` has one entry).

## Fixture demo

| Account | Status | eu-west-1 | us-east-1 | Saving / mo | Spend (MTD) |
|---------|--------|-----------|-----------|-------------|-------------|
| acme-prod 210987654321 | succeeded | 500 GiB EBS £40.00, idle NAT £32.40 | EIP £3.65, idle ALB £16.20 | £92.25 | £1,240.30 |
| acme-staging 345678901234 | succeeded | EIP £3.65 | 120 GiB EBS £9.60, idle NAT £32.40, old snapshot £2.50 | £48.15 | £412.75 |
| acme-sandbox 456789012345 | failed (AssumeRole denied) | — | — | £0.00 | £96.10 |
| **Total** | partial | £76.05 | £64.35 | **£140.40** (£137.90 high-confidence) | £1,749.15 |

## Follow-ups

- Persist per-account history in the database slice; schedule org scans.
- Optional SCP/region-deny awareness per OU.
