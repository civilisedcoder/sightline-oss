# In-account Terraform module (skeleton)

```bash
cd deploy/in-account/terraform
terraform init
terraform apply -var='trusted_principal_arn=arn:aws:iam::ACCOUNT:role/YourRunnerRole'
```

Creates a read-only scanner role equivalent to the CloudFormation template.

## AWS Organizations

In the management or delegated-admin account:

```bash
terraform apply \
  -var='trusted_principal_arn=arn:aws:iam::ACCOUNT:role/YourRunnerRole' \
  -var='org_member_role_name=SightlineReadOnly'
```

Adds read-only Organizations discovery and `sts:AssumeRole` on
`arn:aws:iam::*:role/SightlineReadOnly` (same org only, `aws:ResourceOrgID`).

In each member account (`member-role/`):

```bash
cd member-role
export TF_VAR_external_id=...   # never commit it
terraform apply -var='trusted_org_role_arn=arn:aws:iam::MANAGEMENT_ACCOUNT_ID:role/SightlineInAccountScanner'
```

For org-wide rollout, the CloudFormation StackSet template
`../cloudformation/sightline-member-role.yaml` is usually simpler.

## Optional: Bedrock for the AI layer (off by default)

```bash
terraform apply \
  -var='trusted_principal_arn=arn:aws:iam::ACCOUNT:role/YourRunnerRole' \
  -var='bedrock_model_id=anthropic.claude-3-haiku-20240307-v1:0'
```

Adds `bedrock:InvokeModel` (authorises Converse) on that model / inference
profile only; `bedrock_extra_model_arns` adds the foundation-model ARNs behind a
cross-region inference profile. Empty (default) = no Bedrock access.

## IaC agent read-only plan (optional)

Only used by the IaC agent, which is available in Sightline Enterprise. Leave it off otherwise.

Set `iac_plan_role_arns` to the customer plan role ARN(s) (`deploy/customer-role/sightline-plan-read-only-role.yaml`). This adds `sts:AssumeRole` on exactly those roles, only with session name `sightline-iac-plan`. Default `[]` adds nothing.
