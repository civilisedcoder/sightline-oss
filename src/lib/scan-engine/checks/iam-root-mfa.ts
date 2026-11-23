import {
  IAMClient,
  GetAccountSummaryCommand,
  ListUsersCommand,
  ListAccessKeysCommand,
  GetAccessKeyLastUsedCommand,
  type AccessKeyMetadata,
} from "@aws-sdk/client-iam";
import type {
  AwsCredentialProvider,
  Check,
  Finding,
  ScanContext,
} from "../types";
import { FIXTURE_FINDINGS } from "../fixtures";
import { GLOBAL_REGION } from "../aws-client";
import { awsConfig } from "@/lib/aws/endpoint";

/** Access keys unused for this many days are flagged (or never used). */
const UNUSED_KEY_DAYS = 90;

function clientOpts(region: string, credentials?: AwsCredentialProvider) {
  return credentials ? { region, credentials } : { region };
}

function daysSince(date: Date, now: Date): number {
  return Math.floor((now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24));
}

/**
 * Read-only IAM hygiene:
 * - GetAccountSummary → AccountMFAEnabled (root MFA)
 * - ListUsers / ListAccessKeys / GetAccessKeyLastUsed → unused keys
 *
 * Requires iam:GetAccountSummary, iam:ListUsers, iam:ListAccessKeys,
 * iam:GetAccessKeyLastUsed.
 */
export const iamRootMfaCheck: Check = {
  id: "iam.root-mfa",
  name: "IAM root MFA & unused access keys",
  pillar: "security",
  scope: "global",
  description:
    "Checks AccountMFAEnabled (root user MFA) via GetAccountSummary and flags IAM user access keys unused for 90+ days (read-only).",

  async run(ctx: ScanContext): Promise<Finding[]> {
    if (ctx.useFixtures) {
      return FIXTURE_FINDINGS.filter((f) => f.checkId === this.id);
    }

    const credentials = ctx.credentials;
    const accountId = ctx.accountId ?? "unknown";
    // IAM is global; us-east-1 is conventional for the control plane.
    const iam = new IAMClient(awsConfig(clientOpts("us-east-1", credentials)));
    const findings: Finding[] = [];
    const now = new Date();

    try {
      const summary = await iam.send(new GetAccountSummaryCommand({}));
      const map = summary.SummaryMap ?? {};
      const mfaEnabled = map.AccountMFAEnabled === 1;

      if (!mfaEnabled) {
        findings.push({
          id: `iam-root-mfa-${accountId}`,
          title: "Root user MFA is not enabled",
          severity: "critical",
          pillar: "security",
          resourceArn: `arn:aws:iam::${accountId}:root`,
          resourceType: "AWS::IAM::RootUser",
          region: GLOBAL_REGION,
          accountId,
          evidence: {
            summary: "GetAccountSummary AccountMFAEnabled=0 (root MFA off).",
            raw: { AccountMFAEnabled: map.AccountMFAEnabled ?? 0 },
          },
          fixGuidance:
            "Sign in as the root user and enable MFA (virtual or hardware). Prefer day-to-day work with IAM roles; keep root locked with MFA.",
          status: "open",
          checkId: this.id,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      findings.push({
        id: `iam-root-mfa-error-${accountId}`,
        title: "Could not read IAM account summary (root MFA)",
        severity: "info",
        pillar: "security",
        region: GLOBAL_REGION,
        accountId,
        evidence: `GetAccountSummary failed: ${message}`,
        fixGuidance:
          "Grant iam:GetAccountSummary to the scanner role, then re-run.",
        status: "open",
        checkId: this.id,
      });
    }

    try {
      let marker: string | undefined;
      do {
        const usersPage = await iam.send(
          new ListUsersCommand({ Marker: marker, MaxItems: 50 })
        );
        for (const user of usersPage.Users ?? []) {
          const userName = user.UserName;
          if (!userName) continue;

          let keyMarker: string | undefined;
          do {
            const keysPage = await iam.send(
              new ListAccessKeysCommand({
                UserName: userName,
                Marker: keyMarker,
                MaxItems: 10,
              })
            );
            for (const key of keysPage.AccessKeyMetadata ?? []) {
              const finding = await unusedKeyFinding(
                iam,
                key,
                userName,
                accountId,
                now,
                this.id
              );
              if (finding) findings.push(finding);
            }
            keyMarker = keysPage.IsTruncated ? keysPage.Marker : undefined;
          } while (keyMarker);
        }
        marker = usersPage.IsTruncated ? usersPage.Marker : undefined;
      } while (marker);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      findings.push({
        id: `iam-unused-keys-error-${accountId}`,
        title: "Could not list IAM access keys",
        severity: "info",
        pillar: "security",
        region: GLOBAL_REGION,
        accountId,
        evidence: `ListUsers/ListAccessKeys failed: ${message}`,
        fixGuidance:
          "Grant iam:ListUsers, iam:ListAccessKeys, and iam:GetAccessKeyLastUsed to the scanner role, then re-run.",
        status: "open",
        checkId: this.id,
      });
    }

    return findings;
  },
};

async function unusedKeyFinding(
  iam: IAMClient,
  key: AccessKeyMetadata,
  userName: string,
  accountId: string,
  now: Date,
  checkId: string
): Promise<Finding | null> {
  const accessKeyId = key.AccessKeyId;
  if (!accessKeyId || key.Status !== "Active") return null;

  let lastUsed: Date | undefined;
  let lastService: string | undefined;
  try {
    const used = await iam.send(
      new GetAccessKeyLastUsedCommand({ AccessKeyId: accessKeyId })
    );
    lastUsed = used.AccessKeyLastUsed?.LastUsedDate;
    lastService = used.AccessKeyLastUsed?.ServiceName;
  } catch {
    // Treat as unknown last-used; still flag if CreateDate is old enough.
  }

  const created = key.CreateDate;
  const reference = lastUsed ?? created;
  if (!reference) return null;

  const ageDays = daysSince(reference, now);
  const neverUsed = !lastUsed;

  if (!neverUsed && ageDays < UNUSED_KEY_DAYS) return null;
  if (neverUsed && created && daysSince(created, now) < UNUSED_KEY_DAYS) {
    return null;
  }

  const masked = `${accessKeyId.slice(0, 4)}…${accessKeyId.slice(-4)}`;
  return {
    id: `iam-unused-key-${userName}-${accessKeyId}`,
    title: neverUsed
      ? `IAM access key never used: ${userName} (${masked})`
      : `IAM access key unused ${ageDays}+ days: ${userName} (${masked})`,
    severity: neverUsed ? "high" : "medium",
    pillar: "security",
    resourceArn: `arn:aws:iam::${accountId}:user/${userName}`,
    resourceType: "AWS::IAM::AccessKey",
    region: GLOBAL_REGION,
    accountId,
    evidence: {
      summary: neverUsed
        ? `Access key ${masked} for user ${userName} has no LastUsedDate (created ${created?.toISOString() ?? "unknown"}).`
        : `Access key ${masked} last used ${lastUsed?.toISOString() ?? "unknown"} (service=${lastService ?? "n/a"}); ageDays=${ageDays}.`,
      raw: {
        userName,
        accessKeyIdMasked: masked,
        status: key.Status,
        createDate: created?.toISOString(),
        lastUsedDate: lastUsed?.toISOString(),
        lastService,
        unusedKeyDaysThreshold: UNUSED_KEY_DAYS,
      },
    },
    fixGuidance:
      "Deactivate and delete unused IAM user access keys. Prefer IAM roles and short-lived credentials over long-lived access keys.",
    status: "open",
    checkId,
  };
}
