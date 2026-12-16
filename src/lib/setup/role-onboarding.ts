/**
 * AWS read-only role onboarding: the three ways to create the role in the
 * AWS setup guide — CloudFormation (quick-create link, template download,
 * CLI), Terraform, and manual IAM console steps — all built from the same
 * CloudFormation template model (./role-policies.ts). Pure, isomorphic.
 */
import { CUSTOMER_ROLE_TEMPLATE_YAML } from "./generated/customer-role-template";
import { BEDROCK_ROLE_TEMPLATE_YAML } from "./generated/bedrock-role-template";
import { DEFAULT_ROLE_NAME, LLM_DEFAULT_ROLE_NAME, isValidExternalId, isValidLogBucket, isValidRoleName, type RoleModule, type RoleOptions } from "./role-policies";

export type { RoleModule };

export const ROLE_TEMPLATE_FILE_NAME = "sightline-read-only-role.yaml";
export const CFN_STACK_NAME = "sightline-read-only";
export const LLM_ROLE_TEMPLATE_FILE_NAME = "sightline-bedrock-read-only-role.yaml";
export const LLM_CFN_STACK_NAME = "sightline-bedrock-read-only";

/** Per-module template, file and stack names. */
export const ROLE_KINDS: Record<RoleModule, { template: string; fileName: string; stackName: string; defaultRoleName: string; policyName: string }> = {
  aws: { template: CUSTOMER_ROLE_TEMPLATE_YAML, fileName: ROLE_TEMPLATE_FILE_NAME, stackName: CFN_STACK_NAME, defaultRoleName: DEFAULT_ROLE_NAME, policyName: "SightlineReadOnly" },
  llm: { template: BEDROCK_ROLE_TEMPLATE_YAML, fileName: LLM_ROLE_TEMPLATE_FILE_NAME, stackName: LLM_CFN_STACK_NAME, defaultRoleName: LLM_DEFAULT_ROLE_NAME, policyName: "SightlineBedrockReadOnly" },
};

const yamlQuote = (v: string) => `'${v.replace(/'/g, "''")}'`;

/**
 * The template with parameter defaults prefilled (ExternalId,
 * ScannerPrincipalArn, RoleName, EnableBedrock, BedrockInvocationLogBucket).
 * Only the Parameters block changes; resources are byte-identical.
 */
export function prefilledTemplate(o: RoleOptions, m: RoleModule = "aws"): string {
  const kind = ROLE_KINDS[m];
  const values: Record<string, string | undefined> = {
    ExternalId: o.externalId || undefined,
    ScannerPrincipalArn: o.scannerPrincipalArn && !o.scannerPrincipalArn.includes("YOUR_") ? o.scannerPrincipalArn : undefined,
    RoleName: o.roleName && o.roleName !== kind.defaultRoleName ? o.roleName : undefined,
    EnableBedrock: o.enableBedrock === undefined ? undefined : o.enableBedrock ? "true" : "false",
    BedrockInvocationLogBucket: o.bedrockInvocationLogBucket || undefined,
  };
  const lines = kind.template.split("\n");
  const out: string[] = [];
  let section = "";
  let param: string | null = null;
  let inserted = false;
  const flushDefault = () => {
    if (param && !inserted && values[param] !== undefined) out.push(`    Default: ${yamlQuote(values[param]!)}`);
    inserted = false;
  };
  for (const line of lines) {
    const top = /^([A-Za-z]+):\s*$/.exec(line);
    if (top) {
      flushDefault();
      param = null;
      section = top[1]!;
      out.push(line);
      continue;
    }
    if (section === "Parameters") {
      const p = /^  ([A-Za-z]+):\s*$/.exec(line);
      if (p) {
        flushDefault();
        param = p[1]!;
        out.push(line);
        continue;
      }
      const d = /^    Default:/.exec(line);
      if (d && param && values[param] !== undefined) {
        out.push(`    Default: ${yamlQuote(values[param]!)}`);
        inserted = true;
        continue;
      }
    }
    out.push(line);
  }
  flushDefault();
  return out.join("\n");
}

const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;
export const isValidRegion = (r: string) => REGION_RE.test(r);

/** Only public https URLs on an S3 endpoint are accepted for the quick-create templateURL. */
export function isValidTemplateUrl(u: string | undefined): u is string {
  if (!u || !/^https:\/\//.test(u)) return false;
  try {
    const url = new URL(u);
    if (url.username || url.password) return false;
    return /(^|\.)s3([.-][a-z0-9-]+)?\.amazonaws\.com(\.cn)?$/.test(url.hostname);
  } catch {
    return false;
  }
}

/**
 * CloudFormation console quick-create link with ExternalId and the scanner
 * principal prefilled. Null when no valid https S3 template URL is configured
 * (SIGHTLINE_CFN_TEMPLATE_URL) — the UI then offers download and CLI instead.
 */
/**
 * Warning for the setup page when the scanner principal (who Sightline runs as)
 * is the AWS account root user. Root can't call sts:AssumeRole, so a read-only
 * role trusting it can't be used; null for every other principal kind.
 */
export function scannerPrincipalWarning(kind: string | null | undefined): string | null {
  if (kind !== "root") return null;
  return "Sightline is running as the AWS account root user. The root user can't assume roles, so the read-only role you create here can't be used by it. Run Sightline as an IAM role (an EC2 instance profile, ECS task role or EKS service account) or as an IAM user, or set SIGHTLINE_SCANNER_PRINCIPAL_ARN to the ARN of an IAM role or user, then reload. Avoid using root credentials at all: they have full access to the account.";
}

export function launchStackUrl(input: { templateUrl?: string; region: string; externalId?: string; scannerPrincipalArn?: string; roleName?: string; enableBedrock?: boolean; module?: RoleModule }): string | null {
  if (!isValidTemplateUrl(input.templateUrl)) return null;
  const region = isValidRegion(input.region) ? input.region : "us-east-1";
  const m = input.module ?? "aws";
  const params = new URLSearchParams({ templateURL: input.templateUrl, stackName: ROLE_KINDS[m].stackName });
  if (input.externalId) params.set("param_ExternalId", input.externalId);
  if (input.scannerPrincipalArn && !input.scannerPrincipalArn.includes("YOUR_")) params.set("param_ScannerPrincipalArn", input.scannerPrincipalArn);
  if (input.roleName && input.roleName !== ROLE_KINDS[m].defaultRoleName) params.set("param_RoleName", input.roleName);
  if (m === "aws" && input.enableBedrock !== undefined) params.set("param_EnableBedrock", input.enableBedrock ? "true" : "false");
  return `https://console.aws.amazon.com/cloudformation/home?region=${encodeURIComponent(region)}#/stacks/quickcreate?${params.toString()}`;
}

const shQuote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;

/** `aws cloudformation deploy` with parameter overrides and CAPABILITY_NAMED_IAM. */
export function cloudFormationCli(o: RoleOptions & { region?: string; module?: RoleModule }): string {
  const m = o.module ?? "aws";
  const kind = ROLE_KINDS[m];
  const overrides = [
    `ExternalId=${o.externalId || "<EXTERNAL_ID>"}`,
    `ScannerPrincipalArn=${o.scannerPrincipalArn && !o.scannerPrincipalArn.includes("YOUR_") ? o.scannerPrincipalArn : "<SCANNER_PRINCIPAL_ARN>"}`,
  ];
  if (o.roleName && o.roleName !== kind.defaultRoleName) overrides.push(`RoleName=${o.roleName}`);
  if (m === "aws" && o.enableBedrock !== undefined) overrides.push(`EnableBedrock=${o.enableBedrock ? "true" : "false"}`);
  if (o.bedrockInvocationLogBucket) overrides.push(`BedrockInvocationLogBucket=${o.bedrockInvocationLogBucket}`);
  const region = o.region && isValidRegion(o.region) ? ` \\\n  --region ${o.region}` : "";
  return [
    `aws cloudformation deploy \\`,
    `  --stack-name ${kind.stackName} \\`,
    `  --template-file ${kind.fileName} \\`,
    `  --parameter-overrides ${overrides.map(shQuote).join(" \\\n    ")} \\`,
    `  --capabilities CAPABILITY_NAMED_IAM${region}`,
    ``,
    `aws cloudformation describe-stacks --stack-name ${kind.stackName} \\`,
    `  --query "Stacks[0].Outputs[?OutputKey=='RoleArn'].OutputValue" \\\n  --output text${region}`,
  ].join("\n");
}

export interface ConsoleStep {
  title: string;
  body: string[];
  /** Copyable values shown with the step. */
  values?: { label: string; value: string; mono?: boolean }[];
}

/** Numbered IAM console walkthrough, mirroring the template's trust and permissions. */
export function consoleSteps(o: RoleOptions, m: RoleModule = "aws"): ConsoleStep[] {
  const kind = ROLE_KINDS[m];
  const principal = o.scannerPrincipalArn && !o.scannerPrincipalArn.includes("YOUR_") ? o.scannerPrincipalArn : "<SCANNER_PRINCIPAL_ARN>";
  const account = /^arn:[^:]*:iam::(\d{12}):/.exec(principal)?.[1];
  const roleName = o.roleName ?? kind.defaultRoleName;
  return [
    {
      title: "Open IAM and start a new role",
      body: ["In the AWS console of the account you want to scan, open IAM → Roles → Create role."],
    },
    {
      title: "Choose the trusted entity",
      body: [
        "Under Trusted entity type choose AWS account.",
        account
          ? `Choose Another AWS account and enter the Sightline scanner account ID below (from the trusted principal ${principal}).`
          : "Choose Another AWS account and enter the 12-digit account ID of the Sightline scanner principal shown below.",
        "Tick Require external ID and paste the External ID below. Leave Require MFA unticked.",
      ],
      values: [
        ...(account ? [{ label: "Sightline scanner account ID", value: account, mono: true }] : []),
        { label: "Trusted principal (full ARN)", value: principal, mono: true },
        { label: "External ID", value: o.externalId || "<EXTERNAL_ID>", mono: true },
      ],
    },
    {
      title: "Skip managed policies",
      body: ["On Add permissions, don't attach AWS managed policies (ReadOnlyAccess is broader than Sightline needs). Choose Next."],
    },
    {
      title: "Name the role",
      body: [`Set Role name to ${roleName} and choose Create role. Then open the role and copy its ARN from the Summary.`],
      values: [{ label: "Role name", value: roleName, mono: true }],
    },
    {
      title: "Check the trust policy",
      body: [
        "Open the Trust relationships tab → Edit trust policy and make sure it matches the JSON below (IAM may store the account as its root ARN arn:aws:iam::<account>:root, which trusts the whole account; the External ID condition still applies). Save if you changed it.",
      ],
    },
    {
      title: "Add the permissions policy",
      body: [
        `On the Permissions tab choose Add permissions → Create inline policy → JSON, replace the editor contents with the permissions policy JSON below, choose Next, name it ${kind.policyName} and choose Create policy.`,
        "Or create it as a customer-managed policy (IAM → Policies → Create policy → JSON) with the same JSON and attach it to the role.",
        ...(o.bedrockInvocationLogBucket ? ["Add the optional Bedrock invocation-logs policy the same way (second JSON below)."] : []),
      ],
    },
    {
      title: "Paste the Role ARN into Sightline",
      body: ["Copy the role ARN (arn:aws:iam::<account>:role/" + roleName + ") into the Role ARN field below, then run the permission test."],
    },
  ];
}

export function validateRoleOptions(o: RoleOptions): string[] {
  const errors: string[] = [];
  if (o.externalId && !isValidExternalId(o.externalId)) errors.push("External ID contains characters CloudFormation does not allow.");
  if (o.roleName && !isValidRoleName(o.roleName)) errors.push("Role name must be 1–64 characters of letters, digits and _+=,.@-");
  if (o.bedrockInvocationLogBucket && !isValidLogBucket(o.bedrockInvocationLogBucket)) errors.push("Bucket name must be lowercase letters, digits, dots, hyphens or *.");
  return errors;
}
