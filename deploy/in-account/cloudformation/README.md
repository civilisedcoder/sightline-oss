# In-account CloudFormation

Deploy a **read-only** IAM role in the customer AWS account. Sightline runs with
that role’s credentials (`credentialMode=in-account` or `local`) — no third-party
account access.

```bash
aws cloudformation deploy \
  --stack-name sightline-in-account \
  --template-file sightline-scanner.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides \
    TrustedPrincipalArn=arn:aws:iam::ACCOUNT:role/YourRunnerRole
```

Outputs include `ScannerRoleArn`.

## AWS Organizations

In the management or delegated-admin account, add `OrgMemberRoleName=SightlineReadOnly`
to the parameter overrides to grant read-only org discovery and `sts:AssumeRole`
on that role name (same org only).

Then deploy `sightline-member-role.yaml` to member accounts — it is StackSet
friendly (no exports, no account-specific values):

| Parameter | Default | Notes |
|-----------|---------|-------|
| `MemberRoleName` | `SightlineReadOnly` | Must match the org connection's member role name |
| `TrustedOrgRoleArn` | — | Org role / `ScannerRoleArn` in the management or delegated-admin account |
| `ExternalId` | — | `NoEcho`, min 8 chars; same External ID as the org connection |

See [`docs/organizations.md`](../../../docs/organizations.md) for the StackSet commands.

## Optional: Bedrock for the AI layer (off by default)

Only if Sightline's AI explainer should use Bedrock (`SIGHTLINE_LLM_PROVIDER=bedrock`):
add `BedrockModelId=anthropic.claude-3-haiku-20240307-v1:0` (or your model /
inference profile id). This adds one statement, `bedrock:InvokeModel` (which
authorises the Converse API), on that model only. For cross-region inference
profiles (`eu.*`, `us.*`) also pass the underlying foundation-model ARNs via
`BedrockExtraModelArns`. Leave it empty for OpenAI / OpenRouter or no AI.

## IaC agent read-only plan (optional)

Only used by the IaC agent, which is available in Sightline Enterprise. Leave it off otherwise.

`IacPlanRoleArns` (comma-separated) adds `sts:AssumeRole` on exactly those customer plan roles, session name `sightline-iac-plan` only. Empty by default.
