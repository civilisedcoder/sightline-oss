/**
 * Read-only EC2 instance cost checks. Deterministic; savings only from the
 * verified price table (src/lib/billing/ec2-prices.ts), otherwise unknown.
 */
import { EC2Client, DescribeInstancesCommand, DescribeVolumesCommand, type Instance, type Volume } from "@aws-sdk/client-ec2";
import { CloudWatchClient } from "@aws-sdk/client-cloudwatch";
import type { Check, Finding, ScanContext } from "../types";
import { clientOpts, IDLE_LOOKBACK_DAYS } from "../aws-client";
import { getMetricAggregates, type MetricAggregate } from "../cloudwatch-batch";
import { CURRENT_GEN_REPLACEMENT, ebsGbMonthPrice, ec2HourlyPrice, oneSizeDown } from "@/lib/billing/ec2-prices";
import { HOURS_PER_MONTH } from "@/lib/billing/service-prices";
import { guardedRun, previousGenFamily, tagListToRecord } from "./_helpers";
import { awsConfig } from "@/lib/aws/endpoint";

export const EC2_IDLE_CHECK_ID = "ec2.idle-instances";
export const EC2_STOPPED_CHECK_ID = "ec2.stopped-instances-with-ebs";
export const EC2_PREV_GEN_CHECK_ID = "ec2.previous-generation-instances";
export const EC2_OVERSIZED_CHECK_ID = "ec2.oversized-instances";

export const EC2_INSTANCE_ACTIONS = ["ec2:DescribeInstances"] as const;
export const EC2_STOPPED_ACTIONS = ["ec2:DescribeInstances", "ec2:DescribeVolumes"] as const;
export const EC2_METRIC_ACTIONS = ["ec2:DescribeInstances", "cloudwatch:GetMetricData"] as const;

/** Idle: mean CPU below this and max CPU below IDLE_CPU_MAX… */
export const IDLE_CPU_MEAN = 2;
export const IDLE_CPU_MAX = 10;
/** …and average network (in + out) below this many bytes per hour (~5 MB/day). */
export const IDLE_NET_BYTES_PER_HOUR = (5 * 1024 * 1024) / 24;
/** Oversized: mean CPU below this and max CPU below OVERSIZED_CPU_MAX over 14 days. */
export const OVERSIZED_CPU_MEAN = 10;
export const OVERSIZED_CPU_MAX = 40;

export interface IdleLookback {
  hours: number;
  /** True when shorter than the standard 14 days: findings are flagged low confidence. */
  short: boolean;
  period: number;
}

/**
 * Lookback for the idle check. SIGHTLINE_EC2_IDLE_LOOKBACK_HOURS (1–335) turns on
 * the short-lookback mode for live testing; findings are then low confidence.
 */
export function idleLookback(env: Record<string, string | undefined> = process.env): IdleLookback {
  const raw = Number(env.SIGHTLINE_EC2_IDLE_LOOKBACK_HOURS);
  const std = IDLE_LOOKBACK_DAYS * 24;
  if (Number.isFinite(raw) && raw >= 1 && raw < std) {
    const hours = Math.floor(raw);
    return { hours, short: true, period: hours <= 24 ? 300 : 3600 };
  }
  return { hours: std, short: false, period: 86400 };
}

function arn(i: Instance, region: string, accountId: string) {
  return `arn:aws:ec2:${region}:${accountId}:instance/${i.InstanceId}`;
}

function base(i: Instance, region: string, accountId: string, checkId: string) {
  return {
    pillar: "cost" as const,
    resourceArn: arn(i, region, accountId),
    resourceType: "AWS::EC2::Instance",
    region,
    accountId,
    status: "open" as const,
    checkId,
    tags: tagListToRecord(i.Tags),
  };
}

function label(i: Instance): string {
  const name = i.Tags?.find((t) => t.Key === "Name")?.Value;
  return name ? `${i.InstanceId} (${name})` : i.InstanceId!;
}

function raw(i: Instance) {
  return {
    InstanceId: i.InstanceId,
    InstanceType: i.InstanceType,
    State: i.State?.Name,
    LaunchTime: i.LaunchTime?.toISOString?.(),
    Platform: i.PlatformDetails,
    Lifecycle: i.InstanceLifecycle ?? "on-demand",
    StateTransitionReason: i.StateTransitionReason,
  };
}

/** Linux/UNIX On-Demand only: the verified table has no Windows/RHEL/Spot prices. */
function isPricedLinux(i: Instance): boolean {
  return !i.InstanceLifecycle && (i.PlatformDetails ?? "Linux/UNIX") === "Linux/UNIX";
}

const money = (n: number) => Math.round(n * 100) / 100;

function instanceMonthly(i: Instance, region: string): number | null {
  const p = isPricedLinux(i) ? ec2HourlyPrice(region, i.InstanceType) : undefined;
  return p === undefined ? null : money(p * HOURS_PER_MONTH);
}

export interface InstanceMetrics {
  cpu?: MetricAggregate; // Average per period
  cpuMax?: MetricAggregate; // Maximum per period
  netIn?: MetricAggregate; // Sum per period
  netOut?: MetricAggregate;
}

function cpuStats(m: InstanceMetrics) {
  if (!m.cpu || m.cpu.count === 0 || !m.cpuMax || m.cpuMax.count === 0) return undefined;
  return { mean: m.cpu.mean ?? 0, max: m.cpuMax.max ?? 0, datapoints: m.cpu.count };
}

export function findingsForIdleInstances(
  instances: Instance[],
  metrics: Map<string, InstanceMetrics>,
  region: string,
  accountId: string,
  lb: IdleLookback
): Finding[] {
  const out: Finding[] = [];
  for (const i of instances) {
    if (i.State?.Name !== "running") continue;
    const m = metrics.get(i.InstanceId!) ?? {};
    const cpu = cpuStats(m);
    if (!cpu) continue; // no data = unknown, never "idle"
    // Need most of the window covered (basic monitoring = 5-minute datapoints).
    const expected = Math.floor((lb.hours * 3600) / lb.period);
    if (cpu.datapoints < Math.max(1, Math.floor(expected * 0.8))) continue;
    const netBytes = (m.netIn?.sum ?? 0) + (m.netOut?.sum ?? 0);
    const netPerHour = netBytes / lb.hours;
    if (!(cpu.mean < IDLE_CPU_MEAN && cpu.max < IDLE_CPU_MAX && netPerHour < IDLE_NET_BYTES_PER_HOUR)) continue;
    const monthlyCost = instanceMonthly(i, region);
    const window = lb.short ? `${lb.hours} hour(s) (SHORT lookback, low confidence)` : `${lb.hours / 24} days`;
    out.push({
      ...base(i, region, accountId, EC2_IDLE_CHECK_ID),
      id: `ec2-idle-${i.InstanceId}`,
      title: `Idle EC2 instance: ${label(i)} (${i.InstanceType})${lb.short ? " [short lookback]" : ""}`,
      severity: lb.short ? ("low" as const) : ("medium" as const),
      evidence: {
        summary: `Running instance ${label(i)} averaged ${cpu.mean.toFixed(2)}% CPU (max ${cpu.max.toFixed(2)}%) and ${(netBytes / 1024 / 1024).toFixed(2)} MB of network in+out over the last ${window} (CloudWatch AWS/EC2).${lb.short ? " A short window can miss periodic jobs: confirm over 14 days before acting." : ""}`,
        raw: { ...raw(i), lookbackHours: lb.hours, shortLookback: lb.short, cpuMean: cpu.mean, cpuMax: cpu.max, networkBytes: netBytes, datapoints: cpu.datapoints },
      },
      fixGuidance: "Confirm the instance has no purpose (owner, scheduled jobs), then stop or terminate it, or snapshot and terminate. Sightline does not change resources.",
      costHint: {
        monthlyCost,
        savingPercent: 100,
        category: "idle" as const,
        confidence: lb.short ? 0.3 : 0.8,
        risk: "medium" as const,
        effort: "minutes" as const,
        lookbackDays: lb.short ? Math.round((lb.hours / 24) * 100) / 100 : lb.hours / 24,
        basis:
          monthlyCost === null
            ? "Saving unknown: no verified On-Demand Linux price for this instance type/region (or it is Spot/non-Linux). Attached EBS is not included."
            : `${i.InstanceType} On-Demand Linux $${ec2HourlyPrice(region, i.InstanceType)}/hour × ${HOURS_PER_MONTH} hours (verified ${region} list price). Attached EBS storage not included.${lb.short ? " Short lookback: low confidence." : ""}`,
      },
    });
  }
  return out;
}

export function findingsForOversizedInstances(
  instances: Instance[],
  metrics: Map<string, InstanceMetrics>,
  region: string,
  accountId: string
): Finding[] {
  const out: Finding[] = [];
  const days = IDLE_LOOKBACK_DAYS;
  for (const i of instances) {
    if (i.State?.Name !== "running" || !i.InstanceType) continue;
    const down = oneSizeDown(i.InstanceType);
    if (!down) continue;
    const cpu = cpuStats(metrics.get(i.InstanceId!) ?? {});
    if (!cpu || cpu.datapoints < days - 1) continue;
    // Idle instances belong to the idle check (no double counting).
    if (cpu.mean < IDLE_CPU_MEAN && cpu.max < IDLE_CPU_MAX) continue;
    if (!(cpu.mean < OVERSIZED_CPU_MEAN && cpu.max < OVERSIZED_CPU_MAX)) continue;
    const cur = isPricedLinux(i) ? ec2HourlyPrice(region, i.InstanceType) : undefined;
    const next = isPricedLinux(i) ? ec2HourlyPrice(region, down) : undefined;
    const known = cur !== undefined && next !== undefined;
    out.push({
      ...base(i, region, accountId, EC2_OVERSIZED_CHECK_ID),
      id: `ec2-oversized-${i.InstanceId}`,
      title: `Oversized EC2 instance: ${label(i)} (${i.InstanceType} → ${down})`,
      severity: "low" as const,
      evidence: {
        summary: `Instance ${label(i)} averaged ${cpu.mean.toFixed(1)}% CPU with a daily max of ${cpu.max.toFixed(1)}% over ${days} days. One size down (${down}) halves vCPU and memory; memory use is not visible without the CloudWatch agent, so check it first.`,
        raw: { ...raw(i), suggestedType: down, cpuMean: cpu.mean, cpuMax: cpu.max, lookbackDays: days },
      },
      fixGuidance: `Check memory and peak load, then stop the instance and change its type to ${down} in a maintenance window. Sightline does not change resources.`,
      costHint: {
        monthlyCost: known ? money(cur! * HOURS_PER_MONTH) : null,
        savingPercent: known ? Math.round(((cur! - next!) / cur!) * 10000) / 100 : 0,
        category: "rightsize" as const,
        confidence: 0.6,
        risk: "medium" as const,
        effort: "hours" as const,
        lookbackDays: days,
        basis: known
          ? `(${i.InstanceType} $${cur}/h − ${down} $${next}/h) × ${HOURS_PER_MONTH} hours (verified ${region} On-Demand Linux list prices).`
          : `Saving unknown: no verified On-Demand Linux price for ${i.InstanceType} or ${down} in ${region}.`,
      },
    });
  }
  return out;
}

export function findingsForPreviousGenInstances(instances: Instance[], region: string, accountId: string): Finding[] {
  return instances
    .filter((i) => (i.State?.Name === "running" || i.State?.Name === "stopped") && previousGenFamily(i.InstanceType))
    .map((i) => {
      const fam = previousGenFamily(i.InstanceType)!;
      const size = i.InstanceType!.split(".")[1];
      const repl = CURRENT_GEN_REPLACEMENT[fam] ? `${CURRENT_GEN_REPLACEMENT[fam]}.${size}` : undefined;
      const running = i.State?.Name === "running";
      const cur = isPricedLinux(i) ? ec2HourlyPrice(region, i.InstanceType) : undefined;
      const next = repl && isPricedLinux(i) ? ec2HourlyPrice(region, repl) : undefined;
      const known = running && cur !== undefined && next !== undefined;
      return {
        ...base(i, region, accountId, EC2_PREV_GEN_CHECK_ID),
        id: `ec2-prevgen-${i.InstanceId}`,
        title: `EC2 instance on previous-generation type: ${label(i)} (${i.InstanceType})`,
        severity: "low" as const,
        evidence: {
          summary: `Instance ${label(i)} uses ${i.InstanceType} (previous-generation ${fam} family).${repl ? ` The current-generation equivalent is ${repl}.` : ""}${!running ? " It is stopped, so no compute is billed right now." : ""}`,
          raw: { ...raw(i), suggestedType: repl },
        },
        fixGuidance: `Test the workload on ${repl ?? "a current-generation type"} (check AMI/driver support, e.g. ENA/NVMe), then change the type in a maintenance window.`,
        costHint: {
          monthlyCost: known ? money(cur! * HOURS_PER_MONTH) : null,
          savingPercent: known ? Math.max(0, Math.round(((cur! - next!) / cur!) * 10000) / 100) : 0,
          category: "rightsize" as const,
          confidence: 0.7,
          risk: "low" as const,
          effort: "hours" as const,
          lookbackDays: 0,
          basis: known
            ? `(${i.InstanceType} $${cur}/h − ${repl} $${next}/h) × ${HOURS_PER_MONTH} hours (verified ${region} On-Demand Linux list prices).`
            : !running
              ? "Saving unknown: the instance is stopped (no compute billed now)."
              : `Saving unknown: no verified On-Demand Linux price for ${i.InstanceType}${repl ? ` or ${repl}` : ""} in ${region}.`,
        },
      };
    });
}

export function findingsForStoppedInstances(instances: Instance[], volumes: Volume[], region: string, accountId: string): Finding[] {
  const byId = new Map(volumes.map((v) => [v.VolumeId!, v]));
  const out: Finding[] = [];
  for (const i of instances) {
    if (i.State?.Name !== "stopped") continue;
    const ids = (i.BlockDeviceMappings ?? []).map((b) => b.Ebs?.VolumeId).filter((x): x is string => Boolean(x));
    if (ids.length === 0) continue;
    const vols = ids.map((id) => byId.get(id));
    let total: number | null = 0;
    let gib = 0;
    for (const v of vols) {
      const price = v ? ebsGbMonthPrice(region, v.VolumeType) : undefined;
      if (!v || price === undefined || !v.Size) { total = null; break; }
      gib += v.Size;
      total += v.Size * price;
    }
    // gp3/io1/io2 provisioned IOPS/throughput above baseline are not priced: unknown.
    const extras = vols.some((v) => v && (v.VolumeType === "io1" || v.VolumeType === "io2" || (v.VolumeType === "gp3" && ((v.Iops ?? 3000) > 3000 || (v.Throughput ?? 125) > 125))));
    if (extras) total = null;
    const monthlyCost = total === null ? null : money(total);
    out.push({
      ...base(i, region, accountId, EC2_STOPPED_CHECK_ID),
      id: `ec2-stopped-${i.InstanceId}`,
      title: `Stopped EC2 instance still paying for EBS: ${label(i)}`,
      severity: "low" as const,
      evidence: {
        summary: `Instance ${label(i)} (${i.InstanceType}) is stopped but keeps ${ids.length} EBS volume(s)${gib ? ` totalling ${gib} GiB` : ""}, which are billed while stopped. ${i.StateTransitionReason ?? ""}`.trim(),
        raw: { ...raw(i), volumes: vols.map((v, n) => ({ VolumeId: ids[n], VolumeType: v?.VolumeType, Size: v?.Size, Iops: v?.Iops, Throughput: v?.Throughput })) },
      },
      fixGuidance: "If the instance is no longer needed, snapshot the volumes you want to keep and terminate it (snapshots are cheaper than volumes). Sightline does not change resources.",
      costHint: {
        monthlyCost,
        savingPercent: 100,
        category: "storage" as const,
        confidence: 0.7,
        risk: "medium" as const,
        effort: "minutes" as const,
        lookbackDays: 0,
        basis:
          monthlyCost === null
            ? "Saving unknown: a volume type, size or provisioned IOPS/throughput isn't in the verified EBS price table."
            : `Attached EBS ${gib} GiB × verified ${region} per-GB-month list prices (${[...new Set(vols.map((v) => v!.VolumeType))].join(", ")}). Excludes any snapshot you keep.`,
      },
    });
  }
  return out;
}

async function listInstances(ctx: ScanContext): Promise<Instance[]> {
  const ec2 = new EC2Client(awsConfig(clientOpts(ctx.region, ctx.credentials)));
  const out: Instance[] = [];
  let token: string | undefined;
  do {
    const page = await ec2.send(new DescribeInstancesCommand({ NextToken: token, Filters: [{ Name: "instance-state-name", Values: ["running", "stopped"] }] }));
    for (const r of page.Reservations ?? []) out.push(...(r.Instances ?? []));
    token = page.NextToken;
  } while (token);
  return out;
}

async function instanceMetrics(ctx: ScanContext, ids: string[], start: Date, end: Date, period: number): Promise<Map<string, InstanceMetrics>> {
  const cw = new CloudWatchClient(awsConfig(clientOpts(ctx.region, ctx.credentials)));
  const dims = (id: string) => [{ Name: "InstanceId", Value: id }];
  const agg = await getMetricAggregates(
    cw,
    ids.flatMap((id) => [
      { key: `${id}|cpu`, namespace: "AWS/EC2", metricName: "CPUUtilization", dimensions: dims(id), period, stat: "Average" as const },
      { key: `${id}|cpuMax`, namespace: "AWS/EC2", metricName: "CPUUtilization", dimensions: dims(id), period, stat: "Maximum" as const },
      { key: `${id}|netIn`, namespace: "AWS/EC2", metricName: "NetworkIn", dimensions: dims(id), period, stat: "Sum" as const },
      { key: `${id}|netOut`, namespace: "AWS/EC2", metricName: "NetworkOut", dimensions: dims(id), period, stat: "Sum" as const },
    ]),
    start,
    end
  );
  const m = new Map<string, InstanceMetrics>();
  for (const id of ids) m.set(id, { cpu: agg.get(`${id}|cpu`), cpuMax: agg.get(`${id}|cpuMax`), netIn: agg.get(`${id}|netIn`), netOut: agg.get(`${id}|netOut`) });
  return m;
}

export const ec2IdleInstancesCheck: Check = {
  id: EC2_IDLE_CHECK_ID,
  name: "Idle EC2 instances",
  pillar: "cost",
  scope: "regional",
  description: "Running instances with CPU mean <2% (max <10%) and ~no network over a 14-day lookback (SIGHTLINE_EC2_IDLE_LOOKBACK_HOURS enables a low-confidence short lookback).",
  run(ctx) {
    return guardedRun(this, ctx, EC2_METRIC_ACTIONS, async (accountId) => {
      const lb = idleLookback();
      const end = new Date();
      const start = new Date(end.getTime() - lb.hours * 3_600_000);
      const running = (await listInstances(ctx)).filter((i) => i.State?.Name === "running" && i.LaunchTime && i.LaunchTime.getTime() <= start.getTime());
      if (running.length === 0) return [];
      const m = await instanceMetrics(ctx, running.map((i) => i.InstanceId!), start, end, lb.period);
      return findingsForIdleInstances(running, m, ctx.region, accountId, lb);
    });
  },
};

export const ec2OversizedInstancesCheck: Check = {
  id: EC2_OVERSIZED_CHECK_ID,
  name: "Oversized EC2 instances",
  pillar: "cost",
  scope: "regional",
  description: "Running instances with CPU mean <10% and daily max <40% over 14 days: suggest one size down (medium risk).",
  run(ctx) {
    return guardedRun(this, ctx, EC2_METRIC_ACTIONS, async (accountId) => {
      const end = new Date();
      const start = new Date(end.getTime() - IDLE_LOOKBACK_DAYS * 86_400_000);
      const running = (await listInstances(ctx)).filter(
        (i) => i.State?.Name === "running" && i.InstanceType && oneSizeDown(i.InstanceType) && i.LaunchTime && i.LaunchTime.getTime() <= start.getTime()
      );
      if (running.length === 0) return [];
      const m = await instanceMetrics(ctx, running.map((i) => i.InstanceId!), start, end, 86400);
      return findingsForOversizedInstances(running, m, ctx.region, accountId);
    });
  },
};

export const ec2PreviousGenInstancesCheck: Check = {
  id: EC2_PREV_GEN_CHECK_ID,
  name: "EC2 previous-generation instances",
  pillar: "cost",
  scope: "regional",
  description: "Instances on previous-generation families (t2, m4, c4, r4, …).",
  run(ctx) {
    return guardedRun(this, ctx, EC2_INSTANCE_ACTIONS, async (accountId) => findingsForPreviousGenInstances(await listInstances(ctx), ctx.region, accountId));
  },
};

export const ec2StoppedInstancesCheck: Check = {
  id: EC2_STOPPED_CHECK_ID,
  name: "Stopped EC2 instances with EBS",
  pillar: "cost",
  scope: "regional",
  description: "Stopped instances still paying for attached EBS volumes.",
  run(ctx) {
    return guardedRun(this, ctx, EC2_STOPPED_ACTIONS, async (accountId) => {
      const stopped = (await listInstances(ctx)).filter((i) => i.State?.Name === "stopped");
      const ids = stopped.flatMap((i) => (i.BlockDeviceMappings ?? []).map((b) => b.Ebs?.VolumeId).filter((x): x is string => Boolean(x)));
      if (ids.length === 0) return [];
      const ec2 = new EC2Client(awsConfig(clientOpts(ctx.region, ctx.credentials)));
      const vols: Volume[] = [];
      for (let n = 0; n < ids.length; n += 200) {
        const page = await ec2.send(new DescribeVolumesCommand({ VolumeIds: ids.slice(n, n + 200) }));
        vols.push(...(page.Volumes ?? []));
      }
      return findingsForStoppedInstances(stopped, vols, ctx.region, accountId);
    });
  },
};

export const EC2_CHECKS: Check[] = [ec2IdleInstancesCheck, ec2StoppedInstancesCheck, ec2PreviousGenInstancesCheck, ec2OversizedInstancesCheck];
