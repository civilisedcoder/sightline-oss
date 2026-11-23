import {
  STSClient,
  AssumeRoleCommand,
  GetCallerIdentityCommand,
} from "@aws-sdk/client-sts";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { awsConfig } from "@/lib/aws/endpoint";

export interface AssumeRoleInput {
  roleArn: string;
  externalId: string;
  region?: string;
  sessionName?: string;
  durationSeconds?: number;
}

export interface AssumeRoleResult {
  credentials: AwsCredentialProvider;
  assumedRoleArn: string;
  accountId: string;
  region: string;
  expiration?: string;
}

function clientConfig(region: string, credentials?: AwsCredentialProvider) {
  return credentials ? { region, credentials } : { region };
}

/**
 * Assume a customer IAM role with ExternalId (SaaS connect happy path).
 * Uses the ambient credential chain of the Sightline process as the caller
 * (must be allowed to sts:AssumeRole on the customer role).
 */
export async function assumeCustomerRole(
  input: AssumeRoleInput
): Promise<AssumeRoleResult> {
  const region =
    input.region ??
    process.env.AWS_REGION ??
    process.env.AWS_DEFAULT_REGION ??
    "us-east-1";

  if (!input.roleArn?.startsWith("arn:aws:iam::")) {
    throw new Error("roleArn must be an IAM role ARN (arn:aws:iam::…:role/…)");
  }
  if (!input.externalId || input.externalId.length < 8) {
    throw new Error("externalId must be at least 8 characters");
  }

  const sts = new STSClient(awsConfig(clientConfig(region)));
  const assumed = await sts.send(
    new AssumeRoleCommand({
      RoleArn: input.roleArn,
      RoleSessionName: input.sessionName ?? "sightline-scan",
      ExternalId: input.externalId,
      DurationSeconds: input.durationSeconds ?? 3600,
    })
  );

  const creds = assumed.Credentials;
  if (!creds?.AccessKeyId || !creds.SecretAccessKey || !creds.SessionToken) {
    throw new Error("AssumeRole succeeded but returned incomplete credentials");
  }

  const credentials: AwsCredentialProvider = {
    accessKeyId: creds.AccessKeyId,
    secretAccessKey: creds.SecretAccessKey,
    sessionToken: creds.SessionToken,
  };

  const identitySts = new STSClient(awsConfig(clientConfig(region, credentials)));
  const identity = await identitySts.send(new GetCallerIdentityCommand({}));

  return {
    credentials,
    assumedRoleArn: assumed.AssumedRoleUser?.Arn ?? input.roleArn,
    accountId: identity.Account ?? "unknown",
    region,
    expiration: creds.Expiration?.toISOString(),
  };
}

// ── Organizations: chained AssumeRole into member accounts ────────────────

/** Default role name assumed in each member account of an org connection. */
export const DEFAULT_MEMBER_ROLE_NAME = "SightlineReadOnly";

const ACCOUNT_ID_RE = /^\d{12}$/;
/** IAM role name charset (no path). */
const ROLE_NAME_RE = /^[\w+=,.@-]{1,64}$/;

export function isValidAccountId(id: string): boolean {
  return ACCOUNT_ID_RE.test(id);
}

export function isValidRoleName(name: string): boolean {
  return ROLE_NAME_RE.test(name);
}

/** Partition of an IAM ARN (aws, aws-us-gov, aws-cn); defaults to aws. */
export function arnPartition(arn?: string): string {
  const m = /^arn:(aws[a-z-]*):/.exec(arn ?? "");
  return m?.[1] ?? "aws";
}

/** arn:<partition>:iam::<account>:role/<name> for a member account. */
export function memberRoleArn(
  accountId: string,
  roleName: string,
  partition = "aws"
): string {
  if (!isValidAccountId(accountId)) {
    throw new Error(`Invalid AWS account id: ${accountId}`);
  }
  if (!isValidRoleName(roleName)) {
    throw new Error(`Invalid IAM role name: ${roleName}`);
  }
  return `arn:${partition}:iam::${accountId}:role/${roleName}`;
}

/** Replace any occurrence of a secret (e.g. External ID) with its masked form. */
export function redactSecret(message: string, secret?: string): string {
  if (!secret || secret.length < 4) return message;
  return message.split(secret).join(`****${secret.slice(-4)}`);
}

type StsLike = Pick<STSClient, "send">;

export interface ChainedAssumeRoleInput {
  roleArn: string;
  /** Same ExternalId pattern as the org connection; optional for in-account org scans. */
  externalId?: string;
  /** Credentials of the org (management / delegated-admin) session. Omit for ambient creds. */
  sourceCredentials?: AwsCredentialProvider;
  region: string;
  sessionName?: string;
  /** Injected in tests: builds the STS client from the source session. */
  stsFactory?: (config: { region: string; credentials?: AwsCredentialProvider }) => StsLike;
}

/**
 * Assume a member-account role using the org session's credentials (role
 * chaining). Chained sessions are capped at 1 hour by AWS. Does not call
 * GetCallerIdentity: the account id comes from the role ARN.
 */
export async function assumeMemberRole(
  input: ChainedAssumeRoleInput
): Promise<{ credentials: AwsCredentialProvider; accountId: string; expiration?: string }> {
  const accountId = /^arn:[^:]+:iam::(\d{12}):role\//.exec(input.roleArn)?.[1];
  if (!accountId) {
    throw new Error("roleArn must be an IAM role ARN (arn:aws:iam::<12 digits>:role/…)");
  }
  if (input.externalId !== undefined && input.externalId.length < 8) {
    throw new Error("externalId must be at least 8 characters");
  }
  const sts = input.stsFactory
    ? input.stsFactory({ region: input.region, credentials: input.sourceCredentials })
    : new STSClient(awsConfig(clientConfig(input.region, input.sourceCredentials)));
  const assumed = await sts.send(
    new AssumeRoleCommand({
      RoleArn: input.roleArn,
      RoleSessionName: input.sessionName ?? "sightline-org-scan",
      ...(input.externalId ? { ExternalId: input.externalId } : {}),
      DurationSeconds: 3600,
    })
  );
  const creds = assumed.Credentials;
  if (!creds?.AccessKeyId || !creds.SecretAccessKey || !creds.SessionToken) {
    throw new Error("AssumeRole succeeded but returned incomplete credentials");
  }
  return {
    credentials: {
      accessKeyId: creds.AccessKeyId,
      secretAccessKey: creds.SecretAccessKey,
      sessionToken: creds.SessionToken,
    },
    accountId,
    expiration: creds.Expiration?.toISOString(),
  };
}

/**
 * Trust policy for the member-account role: trusts the org (management or
 * delegated-admin) Sightline role with the same ExternalId condition.
 */
export function buildMemberTrustPolicy(orgRoleArn: string): object {
  return {
    Version: "2012-10-17",
    Statement: [
      {
        Sid: "SightlineOrgMemberAssumeRole",
        Effect: "Allow",
        Principal: { AWS: orgRoleArn },
        Action: "sts:AssumeRole",
        Condition: {
          StringEquals: { "sts:ExternalId": "{{EXTERNAL_ID}}" },
        },
      },
    ],
  };
}

/** Build the customer-side trust policy JSON for SaaS connect. */
export function buildCustomerTrustPolicy(scannerPrincipalArn: string): object {
  return {
    Version: "2012-10-17",
    Statement: [
      {
        Sid: "SightlineSaaSAssumeRole",
        Effect: "Allow",
        Principal: {
          AWS: scannerPrincipalArn,
        },
        Action: "sts:AssumeRole",
        Condition: {
          StringEquals: {
            "sts:ExternalId": "{{EXTERNAL_ID}}",
          },
        },
      },
    ],
  };
}

export function getScannerPrincipalArn(): string {
  return (
    process.env.SIGHTLINE_SCANNER_PRINCIPAL_ARN ??
    process.env.SIGHTLINE_SCANNER_ROLE_ARN ??
    "arn:aws:iam::YOUR_SIGHTLINE_ACCOUNT:role/SightlineScanner"
  );
}
