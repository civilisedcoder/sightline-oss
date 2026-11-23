# Sightline sandbox test kit

Test Sightline live against **your own AWS account** with a few deliberately
wasteful but cheap resources, a budget alarm, and a one-command teardown.
Works for a standalone account or an AWS Organizations management account.

```
sandbox/
  terraform/budget/   AWS Budgets monthly cost budget + email alerts (50/80/100%)
  terraform/waste/    cheap "waste" resources Sightline should flag
  scripts/verify-scan.mjs   runs a scan and checks the waste shows up
```

Sightline's scanner role is **not** duplicated here. The kit reuses
[`deploy/in-account/`](../deploy/in-account/README.md).

> Everything runs on **your machine**, with your credentials. Nothing in this
> folder contains credentials, and none should ever be committed.

## Cost (estimates)

Rough figures from AWS public on-demand list prices for eu-west-2 (London), in
USD, about 730 hours a month, before tax, free tier or credits. They are
estimates, not quotes. Check <https://aws.amazon.com/pricing/>.

| Resource | Default | Estimate / month |
|---|---|---|
| Unattached gp3 volume, 1 GiB | on | ~$0.09 |
| EBS snapshot of that blank volume | on | ~$0.00-0.05 |
| Unassociated Elastic IP (public IPv4) | on | ~$3.65 |
| Minimal VPC, 2 public subnets, IGW | only with ALB/NAT | $0 |
| Idle ALB + empty target group (`enable_idle_alb`) | **off** | ~$16-20+ |
| Idle NAT gateway + EIP (`enable_idle_nat`) | **off** | ~$32-37+ |
| **Default total** | | **~$3.75-4** (about $0.13/day) |

Cost Explorer API calls cost about **$0.01 per request**. Each Sightline scan
makes a few. Tear down as soon as you're done.

## 0. Prerequisites

- AWS CLI v2, Terraform >= 1.5, Node.js 20+, git.
- An **admin IAM Identity Center (SSO) profile or IAM user profile for setup only**.
  **Never use the root user.** Sightline itself only gets a read-only role.
- Enable Cost Explorer: Billing and Cost Management console -> Cost Explorer ->
  *Launch Cost Explorer*. Data can take **up to 24 hours** to appear. Until it
  does, savings fall back to list-price estimates.
- Optional: Cost Explorer -> Preferences -> *Resource-level data at daily
  granularity* (EC2 only; extra AWS charge) for per-resource billing.
- Optional: activate `Project` as a cost allocation tag (Billing -> Cost
  allocation tags) if you want the budget scoped to the sandbox tag.

Set your setup profile (PowerShell / bash):

```powershell
$env:AWS_PROFILE = "my-admin"; $env:AWS_REGION = "eu-west-2"
aws sts get-caller-identity
```
```bash
export AWS_PROFILE=my-admin AWS_REGION=eu-west-2
aws sts get-caller-identity
```

## 1. Budget first

```bash
cd sandbox/terraform/budget
terraform init
terraform apply -var="alert_email=you@example.com"          # optional: -var="monthly_limit_usd=10"
```

Alerts email at 50%, 80% and 100% actual, plus 100% forecast. The budget
covers the whole account by default (the safest backstop).

## 2. Waste stack

```bash
cd ../waste
terraform init
terraform apply                                  # defaults: eu-west-2, ALB and NAT off
# optional, costs more: -var="enable_idle_alb=true" -var="enable_idle_nat=true"
terraform output -json > ../../sandbox-outputs.json   # used by verify-scan; never commit it
```

## 3. Deploy Sightline's read-only role

Get your setup principal ARN. For an SSO session this is the
`arn:aws:sts::...:assumed-role/...` value, so convert it to the role ARN
`arn:aws:iam::<acct>:role/aws-reserved/sso.amazonaws.com/<region>/AWSReservedSSO_...`
(or use `arn:aws:iam::<acct>:root` to let any admin-allowed principal in the account assume it).

```bash
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
export TRUSTED_PRINCIPAL_ARN="arn:aws:iam::${ACCOUNT_ID}:root"
aws cloudformation deploy --region eu-west-2 \
  --stack-name sightline-in-account \
  --template-file deploy/in-account/cloudformation/sightline-scanner.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides TrustedPrincipalArn="$TRUSTED_PRINCIPAL_ARN"
```
```powershell
$ACCOUNT_ID = aws sts get-caller-identity --query Account --output text
aws cloudformation deploy --region eu-west-2 `
  --stack-name sightline-in-account `
  --template-file deploy/in-account/cloudformation/sightline-scanner.yaml `
  --capabilities CAPABILITY_NAMED_IAM `
  --parameter-overrides TrustedPrincipalArn="arn:aws:iam::${ACCOUNT_ID}:root"
```

(For an org management account, add `OrgMemberRoleName=SightlineReadOnly`; see step 7.)
Terraform alternative: `deploy/in-account/terraform`, `-var=trusted_principal_arn=...`.

Add a profile that assumes the read-only role to `~/.aws/config`
(`%USERPROFILE%\.aws\config` on Windows):

```ini
[profile sightline-scanner]
role_arn = arn:aws:iam::<ACCOUNT_ID>:role/SightlineInAccountScanner
source_profile = my-admin
region = eu-west-2
```

(For SSO, set `source_profile = <your sso profile>`
after `aws sso login --profile <your sso profile>`.) Check it:
`aws sts get-caller-identity --profile sightline-scanner` should show
`assumed-role/SightlineInAccountScanner`.

## 4. Run Sightline locally (in-account mode)

From the repo root, with **the scanner profile** (not admin) as Sightline's
credentials:

```bash
export AWS_PROFILE=sightline-scanner AWS_REGION=eu-west-2
export SIGHTLINE_API_SECRET=$(openssl rand -hex 32)
export SIGHTLINE_SESSION_SECRET=$(openssl rand -hex 32)
export SIGHTLINE_REGIONS=eu-west-2          # keep scans (and CE/CloudWatch calls) small
export SIGHTLINE_CURRENCY=GBP
npm ci && npm run build && npm start
echo "$SIGHTLINE_API_SECRET"                # paste this at the login page
```
```powershell
$env:AWS_PROFILE = "sightline-scanner"; $env:AWS_REGION = "eu-west-2"
$env:SIGHTLINE_API_SECRET = -join ((1..32) | % { '{0:x2}' -f (Get-Random -Max 256) })
$env:SIGHTLINE_SESSION_SECRET = -join ((1..32) | % { '{0:x2}' -f (Get-Random -Max 256) })
$env:SIGHTLINE_REGIONS = "eu-west-2"; $env:SIGHTLINE_CURRENCY = "GBP"
npm ci; npm run build; npm start
$env:SIGHTLINE_API_SECRET
```

Open <http://localhost:3000>, log in with the secret, go to the dashboard and
click **Run scan**. A banner saying fixture/demo data means Sightline didn't
get AWS credentials. Check `AWS_PROFILE` in that same shell.

### SaaS-mode alternative (role + ExternalId)

Tests the cross-account `AssumeRole` + ExternalId path from the same account.
`sightline-member-role.yaml` is a read-only role that trusts one role ARN with
an ExternalId, so it works for this:

```bash
EXTERNAL_ID=$(openssl rand -hex 16)          # keep it out of git and logs
aws cloudformation deploy --region eu-west-2 --stack-name sightline-saas-test \
  --template-file deploy/in-account/cloudformation/sightline-member-role.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides MemberRoleName=SightlineSaasTest \
     TrustedOrgRoleArn="arn:aws:iam::${ACCOUNT_ID}:role/SightlineInAccountScanner" \
     ExternalId="$EXTERNAL_ID"
```

The scanner role only allows `sts:AssumeRole` when it was deployed with
`OrgMemberRoleName`, so redeploy step 3 with `OrgMemberRoleName=SightlineSaasTest`
(the condition needs the account to be in an Organization). Otherwise use the
admin profile as Sightline's credentials for this test and set
`TrustedOrgRoleArn` to that principal. Then open `/connect`, enter
`arn:aws:iam::<ACCOUNT_ID>:role/SightlineSaasTest` and the External ID, save,
and click **Run scan**.

## 5. What you should see

| Resource | Sightline check | When |
|---|---|---|
| `sightline-sbx-unattached-gp3` volume | `ec2.unattached-ebs-volumes` | immediately |
| `sightline-sbx-unassociated-eip` | `ec2.unassociated-elastic-ips` | immediately |
| `sightline-sbx-snapshot` | `ec2.old-ebs-snapshots` | **only after 90 days** (not flagged now; that's correct) |
| `sightline-sbx-idle-alb` (if enabled) | `elbv2.idle-application-load-balancers` | immediately (zero registered targets) |
| `sightline-sbx-idle-nat` (if enabled) | `ec2.idle-nat-gateways` | **after 14 days** of zero traffic |
| Account | `iam.root-mfa`, `s3.public-access-block`, `iam.access-analyzer.active-findings` | depends on your account (security findings) |

Savings figures use Cost Explorer once it has data (about 24h). Before that
they're list-price estimates with lower confidence.

Scripted check (API secret from step 4, Sightline running):

```bash
SIGHTLINE_API_SECRET=... node sandbox/scripts/verify-scan.mjs sandbox/sandbox-outputs.json
```

It prints PASS/FAIL/INFO per resource and exits non-zero if a required one is missing.

## 6. Teardown

```bash
cd sandbox/terraform/waste  && terraform destroy
cd ../budget                && terraform destroy -var="alert_email=you@example.com"
aws cloudformation delete-stack --region eu-west-2 --stack-name sightline-in-account
aws cloudformation delete-stack --region eu-west-2 --stack-name sightline-saas-test   # if created

# anything left?  (should print nothing)
aws resourcegroupstaggingapi get-resources --region eu-west-2 \
  --tag-filters Key=Project,Values=sightline-sandbox \
  --query "ResourceTagMappingList[].ResourceARN" --output text
```

Released Elastic IPs and deleted volumes may still show in the tagging API for
a short while. Re-run after a few minutes. Remove the `sightline-scanner` profile
from `~/.aws/config` and delete `sandbox/sandbox-outputs.json`.

## 7. Optional: AWS Organizations test

Check: `aws organizations describe-organization`. If it fails with
`AWSOrganizationsNotInUseException` (or AccessDenied in a member account), the
account isn't a management account and **org testing needs one**. Skip this step.

If it is the management account:

1. Create a member account (a new email address is required). **Closing a member
   account later has a 90-day post-closure period, and there's a limit on how many
   you can close.** Only do this if you're happy to keep or close it.
   ```bash
   aws organizations create-account --email you+sightline-member@example.com --account-name sightline-sbx-member
   aws organizations list-create-account-status --states SUCCEEDED IN_PROGRESS
   ```
2. Redeploy the scanner stack with `OrgMemberRoleName=SightlineReadOnly`; note the
   `ScannerRoleArn` output.
3. Deploy the member role with a service-managed StackSet (enable trusted access for
   CloudFormation StackSets in Organizations first), exactly as in
   [`deploy/in-account/README.md`](../deploy/in-account/README.md#aws-organizations-multi-account),
   with `EXTERNAL_ID=$(openssl rand -hex 16)`.
   The management account does **not** get the member role from a StackSet. Exclude it
   (`excludeAccounts`) or deploy the member role there too.
4. Optionally apply the waste stack in the member account (assume
   `OrganizationAccountAccessRole` with a separate profile) to see per-account savings.
5. Scan: POST `/api/scan` with
   `{"credentialMode":"in-account","scope":"organization","externalId":"<id>","regions":["eu-west-2"]}`.
   Each member appears as an account. A failed AssumeRole shows as an
   `account-error-<acct>` finding without failing the scan.
6. Teardown: `aws cloudformation delete-stack-instances ... --no-retain-stacks`, then
   `delete-stack-set`. Close the member account from the console if you want it gone.

## Safety

- The scanner role is **read-only** (Describe/List/Get, CloudWatch GetMetricData,
  Cost Explorer reads). Sightline makes no write calls.
- Admin is for setup and teardown only. Never use root. Run Sightline with the
  scanner profile.
- Never commit credentials, `.aws/`, `*.tfstate`, `sandbox-outputs.json` or External IDs.
  Terraform state here is local and holds resource IDs only.
- The default stack costs a few dollars a month. ALB and NAT cost more and are off
  by default. Keep the budget alarm on and destroy when finished.
