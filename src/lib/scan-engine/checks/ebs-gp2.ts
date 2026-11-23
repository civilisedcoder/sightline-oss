/**
 * Read-only: attached EBS gp2 volumes that would cost less on gp3 with the
 * same baseline performance. Deterministic, verified list prices only
 * (src/lib/billing/ec2-prices.ts); otherwise the saving is reported unknown.
 *
 * Baseline matched on gp3 (what the IaC codemod writes too):
 *   IOPS       gp2 = 3 IOPS/GiB (min 100, max 16,000); gp3 includes 3,000, so
 *              iops = gp2 baseline when it is higher (extra IOPS are billed).
 *   Throughput gp2 tops out at 250 MiB/s above 170 GiB (128 below); gp3
 *              includes 125, so throughput = 250 for volumes over 170 GiB.
 */
import { EC2Client, DescribeVolumesCommand, type Volume } from "@aws-sdk/client-ec2";
import type { Check, Finding } from "../types";
import { clientOpts } from "../aws-client";
import { ebsGbMonthPrice, GP3_INCLUDED, GP3_PERFORMANCE_USD } from "@/lib/billing/ec2-prices";
import { guardedRun, tagListToRecord } from "./_helpers";
import { awsConfig } from "@/lib/aws/endpoint";

export const EBS_GP2_CHECK_ID = "ec2.gp2-volumes";
export const EBS_GP2_ACTIONS = ["ec2:DescribeVolumes"] as const;
export const EBS_GP2_CONFIDENCE = 0.85;

export interface Gp3Plan {
  gp2Iops: number;
  gp2ThroughputMiBps: number;
  gp3Iops: number;
  gp3ThroughputMiBps: number;
  extraIops: number;
  extraThroughputMiBps: number;
}

/** gp3 settings that keep gp2's baseline for a volume of `sizeGiB`. */
export function gp3PlanFor(sizeGiB: number): Gp3Plan {
  const gp2Iops = Math.min(16_000, Math.max(100, sizeGiB * 3));
  const gp2ThroughputMiBps = sizeGiB > 170 ? 250 : 128;
  const gp3Iops = Math.max(GP3_INCLUDED.iops, gp2Iops);
  const gp3ThroughputMiBps = sizeGiB > 170 ? 250 : GP3_INCLUDED.throughputMiBps;
  return { gp2Iops, gp2ThroughputMiBps, gp3Iops, gp3ThroughputMiBps, extraIops: gp3Iops - GP3_INCLUDED.iops, extraThroughputMiBps: gp3ThroughputMiBps - GP3_INCLUDED.throughputMiBps };
}

/** Monthly gp2 cost and gp3 cost (storage + extra performance), or null without verified prices. */
export function gp2ToGp3Monthly(region: string, sizeGiB: number): { gp2: number; gp3: number; plan: Gp3Plan } | null {
  const g2 = ebsGbMonthPrice(region, "gp2");
  const g3 = ebsGbMonthPrice(region, "gp3");
  const perf = GP3_PERFORMANCE_USD[region];
  const plan = gp3PlanFor(sizeGiB);
  if (g2 === undefined || g3 === undefined || !perf) return null;
  const gp3 = sizeGiB * g3 + plan.extraIops * perf.perIopsMonth + plan.extraThroughputMiBps * perf.perMiBpsMonth;
  return { gp2: Math.round(sizeGiB * g2 * 100) / 100, gp3: Math.round(gp3 * 100) / 100, plan };
}

export function findingsForGp2Volumes(volumes: Volume[], region: string, accountId: string): Finding[] {
  const out: Finding[] = [];
  for (const v of volumes) {
    // Unattached volumes are covered by ec2.unattached-ebs-volumes (delete beats convert).
    if (v.VolumeType !== "gp2" || v.State !== "in-use" || !v.VolumeId || !v.Size) continue;
    const id = v.VolumeId;
    const size = v.Size;
    const m = gp2ToGp3Monthly(region, size);
    const plan = m?.plan ?? gp3PlanFor(size);
    const saving = m ? Math.round((m.gp2 - m.gp3) * 100) / 100 : null;
    if (saving !== null && saving <= 0) continue; // gp3 at matched performance would not be cheaper
    const created = v.CreateTime?.toISOString?.();
    const attachedTo = (v.Attachments ?? []).map((a) => a.InstanceId).filter(Boolean).join(",");
    out.push({
      id: `ebs-gp2-${id}`,
      title: `EBS volume on gp2: ${id} (${size} GiB)`,
      severity: "low",
      pillar: "cost",
      resourceArn: `arn:aws:ec2:${region}:${accountId}:volume/${id}`,
      resourceType: "AWS::EC2::Volume",
      region,
      accountId,
      tags: tagListToRecord(v.Tags),
      status: "open",
      checkId: EBS_GP2_CHECK_ID,
      evidence: {
        summary: `Volume ${id} (${size} GiB, attached to ${attachedTo || "an instance"}) is gp2: baseline ${plan.gp2Iops} IOPS, up to ${plan.gp2ThroughputMiBps} MiB/s. On gp3 with iops=${plan.gp3Iops} and throughput=${plan.gp3ThroughputMiBps} MiB/s it keeps that baseline${m ? ` and costs $${m.gp3}/month instead of $${m.gp2}` : ""}.`,
        raw: {
          VolumeId: id,
          VolumeType: v.VolumeType,
          Size: size,
          Iops: v.Iops,
          Throughput: v.Throughput,
          State: v.State,
          AvailabilityZone: v.AvailabilityZone,
          CreateTime: created,
          AttachedInstanceIds: attachedTo,
          gp2BaselineIops: plan.gp2Iops,
          gp2MaxThroughputMiBps: plan.gp2ThroughputMiBps,
          suggestedIops: plan.gp3Iops,
          suggestedThroughputMiBps: plan.gp3ThroughputMiBps,
        },
      },
      fixGuidance: `Modify the volume to gp3 with iops=${plan.gp3Iops} and throughput=${plan.gp3ThroughputMiBps} (online, no detach). gp2 volumes under 1 TiB can burst to 3,000 IOPS, which gp3 includes as its baseline. One modification per volume every 6 hours.`,
      costHint: {
        monthlyCost: m ? m.gp2 : null,
        savingPercent: m && m.gp2 > 0 ? Math.round(((m.gp2 - m.gp3) / m.gp2) * 1_000_000) / 10_000 : 0,
        category: "storage",
        confidence: EBS_GP2_CONFIDENCE,
        risk: "low",
        effort: "minutes",
        lookbackDays: 0,
        basis: m
          ? `gp2 ${size} GiB × $${ebsGbMonthPrice(region, "gp2")}/GB-mo − (gp3 ${size} GiB × $${ebsGbMonthPrice(region, "gp3")}/GB-mo + ${plan.extraIops} extra IOPS × $${GP3_PERFORMANCE_USD[region]!.perIopsMonth} + ${plan.extraThroughputMiBps} extra MiB/s × $${GP3_PERFORMANCE_USD[region]!.perMiBpsMonth}), ${region} list prices.`
          : `Saving unknown: no verified EBS gp2/gp3 price for ${region}.`,
      },
    });
  }
  return out;
}

/** Demo volumes (fixture mode), built with the same pricing code as live scans. */
export function demoGp2Findings(region: string, accountId = "123456789012"): Finding[] {
  const created = new Date("2025-11-02T09:00:00Z");
  const vols: Record<string, Volume[]> = {
    "us-east-1": [
      { VolumeId: "vol-0fixturegp2big01", VolumeType: "gp2", Size: 3000, State: "in-use", CreateTime: created, AvailabilityZone: "us-east-1a", Attachments: [{ InstanceId: "i-0fixturedb000001" }], Tags: [{ Key: "Name", Value: "warehouse-data" }, { Key: "sightline:repo", Value: "github.com/acme-corp/infra-live" }] },
      { VolumeId: "vol-0fixturegp2sm001", VolumeType: "gp2", Size: 150, State: "in-use", CreateTime: created, AvailabilityZone: "us-east-1b", Attachments: [{ InstanceId: "i-0fixtureweb00001" }], Tags: [{ Key: "Name", Value: "web-root" }] },
    ],
    "eu-west-2": [{ VolumeId: "vol-0fixturegp2ldn01", VolumeType: "gp2", Size: 2500, State: "in-use", CreateTime: created, AvailabilityZone: "eu-west-2a", Attachments: [{ InstanceId: "i-0fixtureetl00001" }], Tags: [{ Key: "Environment", Value: "staging" }] }],
  };
  return findingsForGp2Volumes(vols[region] ?? [], region, accountId);
}

export const ebsGp2VolumesCheck: Check = {
  id: EBS_GP2_CHECK_ID,
  name: "EBS gp2 volumes",
  pillar: "cost",
  scope: "regional",
  description: "Attached gp2 volumes that cost less on gp3 with the same IOPS and throughput baseline (read-only).",
  run(ctx) {
    if (ctx.useFixtures) return Promise.resolve(demoGp2Findings(ctx.region, ctx.accountId ?? "123456789012"));
    return guardedRun(this, ctx, EBS_GP2_ACTIONS, async (accountId) => {
      const ec2 = new EC2Client(awsConfig(clientOpts(ctx.region, ctx.credentials)));
      const volumes: Volume[] = [];
      let token: string | undefined;
      do {
        const page = await ec2.send(new DescribeVolumesCommand({ Filters: [{ Name: "volume-type", Values: ["gp2"] }], NextToken: token }));
        volumes.push(...(page.Volumes ?? []));
        token = page.NextToken;
      } while (token);
      return findingsForGp2Volumes(volumes, ctx.region, accountId);
    });
  },
};
