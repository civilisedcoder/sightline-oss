import {
  AccessAnalyzerClient,
  ListAnalyzersCommand,
  ListFindingsCommand,
  type FindingSummary,
} from "@aws-sdk/client-accessanalyzer";
import { STSClient, GetCallerIdentityCommand } from "@aws-sdk/client-sts";
import { randomUUID } from "crypto";
import type {
  AwsCredentialProvider,
  Check,
  Finding,
  ScanContext,
  Severity,
} from "../types";
import { FIXTURE_FINDINGS } from "../fixtures";
import { awsConfig } from "@/lib/aws/endpoint";

function clientOpts(region: string, credentials?: AwsCredentialProvider) {
  return credentials ? { region, credentials } : { region };
}

function mapAnalyzerSeverity(finding: FindingSummary): Severity {
  const status = (finding.status ?? "").toUpperCase();
  if (status !== "ACTIVE") return "info";

  if (finding.isPublic) return "high";

  const resourceType = String(finding.resourceType ?? "");
  if (resourceType.includes("S3") || resourceType.includes("KMS")) {
    return "high";
  }
  return "medium";
}

function toFinding(
  summary: FindingSummary,
  region: string,
  accountId: string,
  checkId: string
): Finding {
  const id = summary.id ?? randomUUID();
  const resource = summary.resource ?? undefined;
  const title = summary.resourceType
    ? `Access Analyzer: ${summary.resourceType} external/unused access`
    : "Access Analyzer active finding";

  const evidenceParts = [
    `status=${summary.status ?? "unknown"}`,
    summary.isPublic != null ? `isPublic=${summary.isPublic}` : null,
    summary.action?.length ? `actions=${summary.action.join(",")}` : null,
    summary.condition && Object.keys(summary.condition).length > 0
      ? `condition=${JSON.stringify(summary.condition)}`
      : null,
  ].filter(Boolean);

  return {
    id: `aa-${id}`,
    title,
    severity: mapAnalyzerSeverity(summary),
    pillar: "security",
    resourceArn: resource,
    resourceType: summary.resourceType,
    region,
    accountId: summary.resourceOwnerAccount ?? accountId,
    evidence: {
      summary: evidenceParts.join("; "),
      raw: summary,
    },
    fixGuidance:
      "Open IAM Access Analyzer in the AWS console for this finding. Remove unintended external principals or unused permissions, then archive the finding once remediated.",
    status: "open",
    checkId,
  };
}

async function resolveAccountId(
  region: string,
  credentials?: AwsCredentialProvider
): Promise<string> {
  const sts = new STSClient(awsConfig(clientOpts(region, credentials)));
  const identity = await sts.send(new GetCallerIdentityCommand({}));
  return identity.Account ?? "unknown";
}

/**
 * Read-only check: list IAM Access Analyzer analyzers and their ACTIVE findings.
 * Requires access-analyzer:ListAnalyzers, access-analyzer:ListFindings, sts:GetCallerIdentity.
 */
export const accessAnalyzerCheck: Check = {
  id: "iam.access-analyzer.active-findings",
  name: "IAM Access Analyzer — active findings",
  pillar: "security",
  scope: "regional",
  description:
    "Lists Access Analyzer analyzers and maps ACTIVE findings into Sightline findings (read-only).",

  async run(ctx: ScanContext): Promise<Finding[]> {
    if (ctx.useFixtures) {
      return FIXTURE_FINDINGS.filter(
        (f) => f.checkId === this.id || f.checkId === "sightline.fixture-notice"
      );
    }

    const region = ctx.region;
    const credentials = ctx.credentials;
    const client = new AccessAnalyzerClient(awsConfig(clientOpts(region, credentials)));

    const analyzersResp = await client.send(new ListAnalyzersCommand({}));
    const analyzers = analyzersResp.analyzers ?? [];

    if (analyzers.length === 0) {
      return [
        {
          id: `aa-no-analyzer-${region}`,
          title: "No IAM Access Analyzer configured in this region",
          severity: "medium",
          pillar: "security",
          region,
          accountId: ctx.accountId ?? "unknown",
          evidence:
            "ListAnalyzers returned zero analyzers. Without an analyzer, external-access findings are not being monitored.",
          fixGuidance:
            "Create an account-level Access Analyzer (external access) in this region, or enable unused-access analyzer where available.",
          status: "open",
          checkId: this.id,
        },
      ];
    }

    const accountId =
      ctx.accountId ?? (await resolveAccountId(region, credentials));
    const findings: Finding[] = [];

    for (const analyzer of analyzers) {
      const arn = analyzer.arn;
      if (!arn) continue;

      let nextToken: string | undefined;
      do {
        const page = await client.send(
          new ListFindingsCommand({
            analyzerArn: arn,
            filter: {
              status: { eq: ["ACTIVE"] },
            },
            maxResults: 50,
            nextToken,
          })
        );

        for (const item of page.findings ?? []) {
          findings.push(toFinding(item, region, accountId, this.id));
        }
        nextToken = page.nextToken;
      } while (nextToken);
    }

    return findings;
  },
};
