# Connect AWS: roles and permission tests

Use **AWS → Setup** (`/aws/setup`) for a first connection, or **AWS → Connect** (`/aws/connect`) to manage saved roles. The old `/connect` route redirects to `/aws/connect`. This is authenticated configuration, not a public credential-collection endpoint. Admin sets up connections; editors can run scans.

## Choose the credential mode

- **In-account / local:** host Sightline inside your AWS account and give its process temporary scanner-role credentials through your runtime identity. The IAM templates create a role, not app hosting; configure the runtime separately. A role ARN in an environment variable is not an auto-assume instruction in local mode.
- **AssumeRole connection:** deploy a read-only role which trusts your Sightline scanner principal with an External ID condition. Sightline exchanges its runtime identity for a temporary STS session. This also supports the legacy SaaS connection mode; the product's recommended deployment is in-account.

## Create and save a role connection

1. Configure your scanner principal on the server with `SIGHTLINE_SCANNER_PRINCIPAL_ARN` (legacy fallback `SIGHTLINE_SCANNER_ROLE_ARN`). Without it, the API uses a non-working placeholder and the UI hides the trust-principal line. Do not treat that placeholder as a deployable ARN.
2. In the AWS wizard, generate an External ID. Copy it once into your role's trust condition; it is later returned only masked to the last four characters. Keep it private.
3. Review `deploy/customer-role/sightline-read-only-role.yaml`, or the JSON trust/permission policies in `docs/`. Grant only the listed analysis reads. The principal running Sightline must also be allowed to `sts:AssumeRole` on this role.
4. Enter the resulting role ARN, External ID, home region and label privately in Sightline. Select single-account or organization scope.
5. Run the permission tests and fix the missing required actions. A successful connection is not proof that every optional module can read its data; inspect the per-service test results.
6. Choose regions, complete the setup and run a scan. Confirm its source/mode and account/region coverage before acting on results.

External IDs are encrypted at rest with SecretBox (KMS preferred, explicit local AES key otherwise, API-secret-derived fallback for ordinary local settings). Storage is Postgres when DATABASE_URL is set, otherwise gitignored `.data/connections.json` in file mode. Never publish the External ID, account ID or role ARN in screenshots/source. APIs return masked secrets, not retrievable plaintext.

## Regions and organization scope

Explicit request regions take precedence over legacy single region and `SIGHTLINE_REGIONS`. Otherwise enabled-region discovery is attempted; a failure falls back to the home region with a coverage warning. `all` means enabled/opted-in regions. See [Organizations setup](organizations.md) for member-role trust, the shared External ID, account/OU filters and per-account failures.

## Cost Explorer and CUR

Enable Cost Explorer in the billing account. The test includes Cost Explorer reads; a denied call is not zero spend. For resource-level and complex allocation queries, set up [CUR 2.0 and Athena](../deploy/in-account/cur/README.md), paste the outputs into the wizard and Test CUR query. AWS export/crawler setup can take time, and real billing queries can incur charges.

## Least-privilege templates

- `deploy/customer-role/sightline-read-only-role.yaml`: assumed customer analysis role.
- `deploy/in-account/cloudformation/sightline-scanner.yaml` and `deploy/in-account/terraform`: in-account scanner role, optional organization/Bedrock/KMS/plan-role settings.
- `deploy/in-account/cloudformation/sightline-member-role.yaml` and `deploy/in-account/terraform/member-role`: member-account roles.
- `deploy/llm-bedrock-role/sightline-bedrock-read-only-role.yaml`: independent Bedrock billing/metrics role for the LLM setup guide.
- `deploy/customer-role/sightline-plan-read-only-role.yaml`: optional IaC read-only Terraform plan role; not the normal scan role.

Optional CUR permits restricted Athena execution/results-prefix writes; optional KMS/explainer/notifications have separate grants. None permits Sightline to apply or merge customer infrastructure changes.

## Troubleshoot

| Test/result | Check |
|---|---|
| AssumeRole denied | Trust principal, identical External ID, runtime sts:AssumeRole permission, SCP/boundary and correct role |
| No scanner principal shown | Set the server's scanner principal; the placeholder must not be trusted |
| "Root account credentials detected" on the setup page | Sightline is running with the AWS account root user's credentials. Root can't call `sts:AssumeRole`, so the read-only role can't be used. Run Sightline as an IAM role (EC2 instance profile, ECS task role, EKS service account) or an IAM user, or set `SIGHTLINE_SCANNER_PRINCIPAL_ARN` to that role or user, then reload. Stop using root credentials: they have full access to the account. |
| CE denied/no figures | Billing account, Cost Explorer enabled, role CE actions and propagation time |
| Partial scan | Per-account/per-region errors, opt-in regions and optional service permissions |
| Fixture result | This is sample data, not a real-account validation |
| Secret decryption fails | Restore the correct key or re-enter the External ID; follow the rotation runbook |

For production deployment, recovery and encryption rotation, follow the [User Guide](user-guide.md), [Developer Guide](developer-guide.md) and [operator runbook](operations/runbook.md).

## Three ways to create the read-only role

**AWS → Setup** (`/aws/setup`), step 2, has three tabs next to each other. All three create the same role from [`deploy/customer-role/sightline-read-only-role.yaml`](../deploy/customer-role/sightline-read-only-role.yaml): the trust policy allows only your Sightline scanner principal with your External ID, and the permissions are List/Describe/Get reads only. The permissions-policy and trust-policy JSON shown in the console tab are generated from that template, and a unit test fails if they differ.

Generate an External ID first. Admins can reopen the setup guide later and the External ID is filled in again (loading it is written to the audit log).

### CloudFormation

- **Launch stack**: a CloudFormation quick-create link (`https://console.aws.amazon.com/cloudformation/home?region=<region>#/stacks/quickcreate?templateURL=…&stackName=sightline-read-only&param_ExternalId=…&param_ScannerPrincipalArn=…`). It only appears when `SIGHTLINE_CFN_TEMPLATE_URL` is a public https S3 URL of the template (for example `https://<bucket>.s3.<region>.amazonaws.com/sightline-read-only-role.yaml`). Sightline doesn't host the template, so without that setting the button is hidden and you use one of the next two.
- **Download template**: downloads the template with `ExternalId` and `ScannerPrincipalArn` filled in as parameter defaults. In the CloudFormation console choose **Create stack → With new resources → Upload a template file**. The downloaded file contains the External ID, so keep it private.
- **AWS CLI**: copy the `aws cloudformation deploy` command, which passes `--parameter-overrides` and `--capabilities CAPABILITY_NAMED_IAM`, then the `describe-stacks` command that prints the `RoleArn` output.

Then paste the `RoleArn` output into **Role ARN** and continue to the permission test.

Template parameters: `ExternalId`, `ScannerPrincipalArn`, `RoleName` (default `SightlineReadOnly`), `EnableBedrock` (default `true`, adds read-only Bedrock listing for the LLM module), `BedrockInvocationLogBucket` (optional, off by default). Output: `RoleArn`.

### Terraform

Copy the Terraform snippet, export the External ID as `TF_VAR_sightline_external_id`, run `terraform apply`, and paste the `sightline_role_arn` output. The in-account module is in [`deploy/in-account/terraform`](../deploy/in-account/terraform).

### Manual (IAM console)

1. IAM → **Roles** → **Create role**.
2. **Trusted entity type**: AWS account → **Another AWS account**, and enter the Sightline scanner account ID (shown in the tab). Tick **Require external ID** and paste the External ID shown (copyable). Leave **Require MFA** unticked. Choose **Next**.
3. On **Add permissions** don't attach managed policies such as `ReadOnlyAccess`. Choose **Next**.
4. **Role name**: `SightlineReadOnly`. Choose **Create role**.
5. Open the role → **Trust relationships** → **Edit trust policy** and check it matches the trust-policy JSON in the tab.
6. **Permissions** → **Add permissions** → **Create inline policy** → **JSON**. Paste the permissions-policy JSON from the tab (it includes the optional Bedrock statement unless you untick it), name it `SightlineReadOnly`, and create it. A customer-managed policy with the same JSON works too.
7. Copy the role ARN and paste it into **Role ARN** in Sightline.
