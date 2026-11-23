import {
  EC2Client,
  DescribeVolumesCommand,
  DescribeSnapshotsCommand,
  type Volume,
  type Snapshot,
} from "@aws-sdk/client-ec2";
import type { Check, Finding, ScanContext } from "../types";
import { tagsToRecord } from "../tags";
import { FIXTURE_FINDINGS } from "../fixtures";
import {
  clientOpts,
  isAccessDenied,
  permissionFailureFinding,
} from "../aws-client";
import { awsConfig } from "@/lib/aws/endpoint";

export const UNATTACHED_EBS_CHECK_ID = "ec2.unattached-ebs-volumes";
export const OLD_SNAPSHOTS_CHECK_ID = "ec2.old-ebs-snapshots";

/** Snapshots older than this many days are flagged (age ≠ proven unused). */
export const OLD_SNAPSHOT_AGE_DAYS = 90;

export const UNATTACHED_EBS_ACTIONS = [
  "ec2:DescribeVolumes",
  "ec2:DescribeSnapshots",
] as const;

function volumeArn(region: string, accountId: string, volumeId: string): string {
  return `arn:aws:ec2:${region}:${accountId}:volume/${volumeId}`;
}

function snapshotArn(region: string, accountId: string, snapshotId: string): string {
  return `arn:aws:ec2:${region}:${accountId}:snapshot/${snapshotId}`;
}

export function findingsForUnattachedVolumes(
  volumes: Volume[],
  region: string,
  accountId: string,
  checkId: string
): Finding[] {
  return volumes
    .filter((v) => v.State === "available" && v.VolumeId)
    .map((v) => {
      const id = v.VolumeId!;
      const size = v.Size ?? 0;
      const created = v.CreateTime?.toISOString?.() ?? String(v.CreateTime ?? "unknown");
      return {
        id: `ebs-unattached-${id}`,
        title: `Unattached EBS volume: ${id} (${size} GiB)`,
        severity: "medium" as const,
        pillar: "cost" as const,
        resourceArn: volumeArn(region, accountId, id),
        resourceType: "AWS::EC2::Volume",
        region,
        accountId,
        evidence: {
          summary: `Volume ${id} is in state=available (not attached to any instance). sizeGiB=${size}; volumeType=${v.VolumeType ?? "unknown"}; createTime=${created}. Unattached volumes still incur EBS storage charges.`,
          raw: {
            VolumeId: id,
            State: v.State,
            Size: v.Size,
            VolumeType: v.VolumeType,
            AvailabilityZone: v.AvailabilityZone,
            CreateTime: created,
          },
        },
        tags: tagsToRecord(v.Tags),
        fixGuidance:
          "Confirm the volume is not needed for a snapshot or future attach. If unused, create a snapshot only if you need the data, then delete the volume. Sightline does not delete resources.",
        status: "open" as const,
        checkId,
      };
    });
}

export function findingsForOldSnapshots(
  snapshots: Snapshot[],
  region: string,
  accountId: string,
  checkId: string,
  now = new Date(),
  ageDays = OLD_SNAPSHOT_AGE_DAYS
): Finding[] {
  const cutoff = now.getTime() - ageDays * 24 * 60 * 60 * 1000;
  return snapshots
    .filter((s) => s.SnapshotId && s.StartTime && s.StartTime.getTime() < cutoff)
    .map((s) => {
      const id = s.SnapshotId!;
      const start = s.StartTime!.toISOString();
      const age = Math.floor((now.getTime() - s.StartTime!.getTime()) / (24 * 60 * 60 * 1000));
      return {
        id: `ebs-old-snap-${id}`,
        title: `EBS snapshot older than ${ageDays} days: ${id}`,
        severity: "low" as const,
        pillar: "cost" as const,
        resourceArn: snapshotArn(region, accountId, id),
        resourceType: "AWS::EC2::Snapshot",
        region,
        accountId,
        evidence: {
          summary: `Snapshot ${id} started ${start} (${age} days ago). Age alone does not prove the snapshot is unused; review backup retention before deleting. Snapshot storage is billed per GB-month.`,
          raw: {
            SnapshotId: id,
            StartTime: start,
            VolumeSize: s.VolumeSize,
            Description: s.Description,
            ageDays: age,
            thresholdDays: ageDays,
          },
        },
        tags: tagsToRecord(s.Tags),
        fixGuidance:
          "Review retention policy and AMI dependencies. Delete only snapshots you no longer need. Sightline does not delete resources.",
        status: "open" as const,
        checkId,
      };
    });
}

/**
 * Read-only: unattached EBS volumes (state=available) in the scan region.
 * Also lists account-owned snapshots older than OLD_SNAPSHOT_AGE_DAYS as low-severity cost findings.
 */
export const unattachedEbsVolumesCheck: Check = {
  id: UNATTACHED_EBS_CHECK_ID,
  name: "Unattached EBS volumes",
  pillar: "cost",
  scope: "regional",
  description:
    "Lists EBS volumes in state=available (unattached) and account-owned snapshots older than 90 days (read-only).",

  async run(ctx: ScanContext): Promise<Finding[]> {
    if (ctx.useFixtures) {
      return FIXTURE_FINDINGS.filter(
        (f) => f.checkId === this.id || f.checkId === OLD_SNAPSHOTS_CHECK_ID
      );
    }

    const region = ctx.region;
    const accountId = ctx.accountId ?? "unknown";
    const ec2 = new EC2Client(awsConfig(clientOpts(region, ctx.credentials)));
    const findings: Finding[] = [];

    try {
      const volumes: Volume[] = [];
      let nextToken: string | undefined;
      do {
        const page = await ec2.send(
          new DescribeVolumesCommand({
            Filters: [{ Name: "status", Values: ["available"] }],
            NextToken: nextToken,
          })
        );
        volumes.push(...(page.Volumes ?? []));
        nextToken = page.NextToken;
      } while (nextToken);

      findings.push(...findingsForUnattachedVolumes(volumes, region, accountId, this.id));
    } catch (err) {
      if (isAccessDenied(err)) {
        return [
          permissionFailureFinding({
            checkId: this.id,
            name: this.name,
            pillar: "cost",
            region,
            accountId,
            err,
            requiredActions: [...UNATTACHED_EBS_ACTIONS],
          }),
        ];
      }
      throw err;
    }

    try {
      const snapshots: Snapshot[] = [];
      let nextToken: string | undefined;
      do {
        const page = await ec2.send(
          new DescribeSnapshotsCommand({
            OwnerIds: ["self"],
            NextToken: nextToken,
          })
        );
        snapshots.push(...(page.Snapshots ?? []));
        nextToken = page.NextToken;
      } while (nextToken);

      findings.push(
        ...findingsForOldSnapshots(snapshots, region, accountId, OLD_SNAPSHOTS_CHECK_ID)
      );
    } catch (err) {
      if (isAccessDenied(err)) {
        findings.push(
          permissionFailureFinding({
            checkId: OLD_SNAPSHOTS_CHECK_ID,
            name: "Old EBS snapshots",
            pillar: "cost",
            region,
            accountId,
            err,
            requiredActions: ["ec2:DescribeSnapshots"],
          })
        );
      } else {
        throw err;
      }
    }

    return findings;
  },
};
