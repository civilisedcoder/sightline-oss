import {
  S3Client,
  ListBucketsCommand,
  GetPublicAccessBlockCommand,
  GetBucketLocationCommand,
  type PublicAccessBlockConfiguration,
} from "@aws-sdk/client-s3";
import type {
  AwsCredentialProvider,
  Check,
  Finding,
  ScanContext,
} from "../types";
import { FIXTURE_FINDINGS } from "../fixtures";
import { awsConfig } from "@/lib/aws/endpoint";

function clientOpts(region: string, credentials?: AwsCredentialProvider) {
  return credentials ? { region, credentials } : { region };
}

function isFullyBlocked(cfg?: PublicAccessBlockConfiguration | null): boolean {
  if (!cfg) return false;
  return (
    cfg.BlockPublicAcls === true &&
    cfg.IgnorePublicAcls === true &&
    cfg.BlockPublicPolicy === true &&
    cfg.RestrictPublicBuckets === true
  );
}

function describeBlock(cfg?: PublicAccessBlockConfiguration | null): string {
  if (!cfg) return "no Public Access Block configuration";
  return [
    `BlockPublicAcls=${cfg.BlockPublicAcls === true}`,
    `IgnorePublicAcls=${cfg.IgnorePublicAcls === true}`,
    `BlockPublicPolicy=${cfg.BlockPublicPolicy === true}`,
    `RestrictPublicBuckets=${cfg.RestrictPublicBuckets === true}`,
  ].join("; ");
}

async function resolveBucketRegion(
  controlPlane: S3Client,
  bucket: string,
  fallbackRegion: string
): Promise<string> {
  try {
    const loc = await controlPlane.send(
      new GetBucketLocationCommand({ Bucket: bucket })
    );
    // AWS returns null/undefined for us-east-1; "EU" is the legacy alias.
    const constraint = loc.LocationConstraint as string | undefined;
    if (!constraint) return "us-east-1";
    if (constraint === "EU") return "eu-west-1";
    return constraint;
  } catch {
    return fallbackRegion;
  }
}

/**
 * Read-only check: ListBuckets + GetPublicAccessBlock per bucket.
 * Emits findings when public access is not fully blocked.
 * Requires s3:ListAllMyBuckets, s3:GetBucketPublicAccessBlock,
 * s3:GetBucketLocation (for correct regional client).
 */
export const s3PublicAccessBlockCheck: Check = {
  id: "s3.public-access-block",
  name: "S3 Public Access Block",
  pillar: "security",
  scope: "global",
  description:
    "Lists S3 buckets and checks that Public Access Block is fully enabled on each (read-only).",

  async run(ctx: ScanContext): Promise<Finding[]> {
    if (ctx.useFixtures) {
      return FIXTURE_FINDINGS.filter((f) => f.checkId === this.id);
    }

    const region = ctx.region;
    const credentials = ctx.credentials;
    const accountId = ctx.accountId ?? "unknown";
    // ListBuckets is always against us-east-1 / control plane
    const control = new S3Client(awsConfig(clientOpts(region, credentials)));

    const listed = await control.send(new ListBucketsCommand({}));
    const buckets = listed.Buckets ?? [];

    if (buckets.length === 0) {
      return [
        {
          id: `s3-pab-no-buckets-${accountId}`,
          title: "No S3 buckets in this account",
          severity: "info",
          pillar: "security",
          region,
          accountId,
          evidence: "ListBuckets returned zero buckets.",
          fixGuidance:
            "No action required for Public Access Block when there are no buckets. Re-run after creating buckets.",
          status: "open",
          checkId: this.id,
        },
      ];
    }

    const findings: Finding[] = [];

    for (const b of buckets) {
      const name = b.Name;
      if (!name) continue;

      const bucketRegion = await resolveBucketRegion(control, name, region);
      const regional = new S3Client(awsConfig(clientOpts(bucketRegion, credentials)));

      try {
        const pab = await regional.send(
          new GetPublicAccessBlockCommand({ Bucket: name })
        );
        const cfg = pab.PublicAccessBlockConfiguration;
        if (!isFullyBlocked(cfg)) {
          findings.push({
            id: `s3-pab-${name}`,
            title: `S3 bucket Public Access Block incomplete: ${name}`,
            severity: "high",
            pillar: "security",
            resourceArn: `arn:aws:s3:::${name}`,
            resourceType: "AWS::S3::Bucket",
            region: bucketRegion,
            accountId,
            evidence: {
              summary: describeBlock(cfg),
              raw: cfg ?? null,
            },
            fixGuidance:
              "Enable all four S3 Public Access Block settings on this bucket (BlockPublicAcls, IgnorePublicAcls, BlockPublicPolicy, RestrictPublicBuckets), or set them at the account level and ensure the bucket inherits them.",
            status: "open",
            checkId: this.id,
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const missing =
          message.includes("NoSuchPublicAccessBlockConfiguration") ||
          message.includes("The public access block configuration was not found");

        if (missing) {
          findings.push({
            id: `s3-pab-missing-${name}`,
            title: `S3 bucket has no Public Access Block: ${name}`,
            severity: "high",
            pillar: "security",
            resourceArn: `arn:aws:s3:::${name}`,
            resourceType: "AWS::S3::Bucket",
            region: bucketRegion,
            accountId,
            evidence: "GetPublicAccessBlock: configuration not found for this bucket.",
            fixGuidance:
              "Apply a Public Access Block configuration with all four settings enabled on this bucket (or at account level).",
            status: "open",
            checkId: this.id,
          });
        } else {
          findings.push({
            id: `s3-pab-error-${name}`,
            title: `Could not read Public Access Block for ${name}`,
            severity: "info",
            pillar: "security",
            resourceArn: `arn:aws:s3:::${name}`,
            resourceType: "AWS::S3::Bucket",
            region: bucketRegion,
            accountId,
            evidence: `GetPublicAccessBlock failed: ${message}`,
            fixGuidance:
              "Grant s3:GetBucketPublicAccessBlock (and s3:GetBucketLocation) on this bucket to the scanner role, then re-run.",
            status: "open",
            checkId: this.id,
          });
        }
      }
    }

    return findings;
  },
};
