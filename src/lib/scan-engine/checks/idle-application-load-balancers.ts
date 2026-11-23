import {
  ElasticLoadBalancingV2Client,
  DescribeLoadBalancersCommand,
  DescribeTargetGroupsCommand,
  DescribeTargetHealthCommand,
  type LoadBalancer,
  type TargetGroup,
} from "@aws-sdk/client-elastic-load-balancing-v2";
import { CloudWatchClient } from "@aws-sdk/client-cloudwatch";
import type { Check, Finding, ScanContext } from "../types";
import { FIXTURE_FINDINGS } from "../fixtures";
import { getMetricSums, type MetricSumQuery } from "../cloudwatch-batch";
import {
  clientOpts,
  isAccessDenied,
  permissionFailureFinding,
  IDLE_LOOKBACK_DAYS,
  lookbackWindow,
} from "../aws-client";
import { awsConfig } from "@/lib/aws/endpoint";

export const IDLE_ALB_CHECK_ID = "elbv2.idle-application-load-balancers";

export const IDLE_ALB_ACTIONS = [
  "elasticloadbalancing:DescribeLoadBalancers",
  "elasticloadbalancing:DescribeTargetGroups",
  "elasticloadbalancing:DescribeTargetHealth",
  "cloudwatch:GetMetricData",
] as const;

/** CloudWatch LoadBalancer dimension = ARN suffix after "loadbalancer/". */
export function albMetricDimension(arn: string): string | undefined {
  const marker = "loadbalancer/";
  const idx = arn.indexOf(marker);
  if (idx < 0) return undefined;
  return arn.slice(idx + marker.length);
}

export async function countRegisteredTargets(
  elbv2: ElasticLoadBalancingV2Client,
  loadBalancerArn: string
): Promise<number> {
  const groups: TargetGroup[] = [];
  let nextMarker: string | undefined;
  do {
    const page = await elbv2.send(
      new DescribeTargetGroupsCommand({
        LoadBalancerArn: loadBalancerArn,
        Marker: nextMarker,
      })
    );
    groups.push(...(page.TargetGroups ?? []));
    nextMarker = page.NextMarker;
  } while (nextMarker);

  let count = 0;
  for (const tg of groups) {
    if (!tg.TargetGroupArn) continue;
    const health = await elbv2.send(
      new DescribeTargetHealthCommand({ TargetGroupArn: tg.TargetGroupArn })
    );
    count += (health.TargetHealthDescriptions ?? []).length;
  }
  return count;
}

/** Daily period, Sum statistic — unchanged from the GetMetricStatistics version. */
export const ALB_METRIC_PERIOD_SECONDS = 86400;

/** GetMetricData query for one ALB's RequestCount. */
export function albRequestCountQuery(loadBalancerDimension: string): MetricSumQuery {
  return {
    key: loadBalancerDimension,
    namespace: "AWS/ApplicationELB",
    metricName: "RequestCount",
    dimensions: [{ Name: "LoadBalancer", Value: loadBalancerDimension }],
    period: ALB_METRIC_PERIOD_SECONDS,
  };
}

/**
 * RequestCount sums for many ALBs in batched GetMetricData calls
 * (up to 500 queries per call). Keyed by CloudWatch LoadBalancer dimension.
 */
export async function sumAlbRequestCountBatch(
  cw: Pick<CloudWatchClient, "send">,
  loadBalancerDimensions: string[],
  start: Date,
  end: Date
): Promise<Map<string, number>> {
  const unique = [...new Set(loadBalancerDimensions)];
  return getMetricSums(cw, unique.map(albRequestCountQuery), start, end);
}

/**
 * Idle criteria (documented, read-only):
 * An Application Load Balancer is idle when either:
 *   (a) it has zero registered targets across all target groups, or
 *   (b) CloudWatch RequestCount sum over IDLE_LOOKBACK_DAYS is 0
 *       (and the LB is at least as old as the lookback window).
 */
export async function findingsForIdleAlbs(
  lbs: LoadBalancer[],
  opts: {
    region: string;
    accountId: string;
    checkId: string;
    elbv2: ElasticLoadBalancingV2Client;
    cw: Pick<CloudWatchClient, "send">;
    start: Date;
    end: Date;
    lookbackDays: number;
  }
): Promise<Finding[]> {
  type Candidate = {
    arn: string;
    name: string;
    created?: Date;
    oldEnough: boolean;
    registered: number;
    dim?: string;
  };
  const candidates: Candidate[] = [];
  for (const lb of lbs) {
    if (lb.Type !== "application" || !lb.LoadBalancerArn || !lb.LoadBalancerName) {
      continue;
    }
    const arn = lb.LoadBalancerArn;
    const created = lb.CreatedTime;
    candidates.push({
      arn,
      name: lb.LoadBalancerName,
      created,
      oldEnough: !created || created.getTime() <= opts.start.getTime(),
      registered: await countRegisteredTargets(opts.elbv2, arn),
      dim: albMetricDimension(arn),
    });
  }

  // One batched GetMetricData pass for every ALB that is old enough to judge.
  const dims = candidates
    .filter((c) => c.dim && c.oldEnough)
    .map((c) => c.dim as string);
  const requestCounts =
    dims.length > 0
      ? await sumAlbRequestCountBatch(opts.cw, dims, opts.start, opts.end)
      : new Map<string, number>();

  const findings: Finding[] = [];
  for (const c of candidates) {
    const { arn, name, created, oldEnough, registered, dim } = c;
    let requestCount = 0;
    if (dim && oldEnough) {
      requestCount = requestCounts.get(dim) ?? 0;
    }

    const noTargets = registered === 0;
    const noRequests = oldEnough && requestCount === 0;
    if (!noTargets && !noRequests) continue;

    const reasons: string[] = [];
    if (noTargets) reasons.push("zero registered targets across target groups");
    if (noRequests) {
      reasons.push(
        `CloudWatch RequestCount sum=0 over the last ${opts.lookbackDays} days`
      );
    }

    findings.push({
      // ALB names are only unique per region, so the id carries the region.
      id: `alb-idle-${opts.region}-${name}`,
      title: `Idle Application Load Balancer: ${name}`,
      severity: "medium",
      pillar: "cost",
      resourceArn: arn,
      resourceType: "AWS::ElasticLoadBalancingV2::LoadBalancer",
      region: opts.region,
      accountId: opts.accountId,
      evidence: {
        summary: `ALB ${name} appears idle: ${reasons.join("; ")}. Application Load Balancers are billed per hour and per LCU-hour.`,
        raw: {
          LoadBalancerName: name,
          LoadBalancerArn: arn,
          registeredTargetCount: registered,
          requestCountSum: requestCount,
          lookbackDays: opts.lookbackDays,
          CreatedTime: created?.toISOString?.() ?? created,
          reasons,
        },
      },
      fixGuidance:
        "Confirm the load balancer is not required for a standby path. If unused, delete the ALB (and unused target groups / listeners). Sightline does not delete resources.",
      status: "open",
      checkId: opts.checkId,
    });
  }

  return findings;
}

export const idleApplicationLoadBalancersCheck: Check = {
  id: IDLE_ALB_CHECK_ID,
  name: "Idle Application Load Balancers",
  pillar: "cost",
  scope: "regional",
  description:
    "Flags Application Load Balancers with no registered targets or zero CloudWatch RequestCount over a 14-day lookback (read-only).",

  async run(ctx: ScanContext): Promise<Finding[]> {
    if (ctx.useFixtures) {
      return FIXTURE_FINDINGS.filter((f) => f.checkId === this.id);
    }

    const region = ctx.region;
    const accountId = ctx.accountId ?? "unknown";
    const elbv2 = new ElasticLoadBalancingV2Client(awsConfig(
      clientOpts(region, ctx.credentials)
    ));
    const cw = new CloudWatchClient(awsConfig(clientOpts(region, ctx.credentials)));
    const { start, end } = lookbackWindow(IDLE_LOOKBACK_DAYS);

    const lbs: LoadBalancer[] = [];
    try {
      let nextMarker: string | undefined;
      do {
        const page = await elbv2.send(
          new DescribeLoadBalancersCommand({ Marker: nextMarker })
        );
        lbs.push(...(page.LoadBalancers ?? []));
        nextMarker = page.NextMarker;
      } while (nextMarker);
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
            requiredActions: [...IDLE_ALB_ACTIONS],
          }),
        ];
      }
      throw err;
    }

    try {
      return await findingsForIdleAlbs(lbs, {
        region,
        accountId,
        checkId: this.id,
        elbv2,
        cw,
        start,
        end,
        lookbackDays: IDLE_LOOKBACK_DAYS,
      });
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
            requiredActions: [...IDLE_ALB_ACTIONS],
          }),
        ];
      }
      throw err;
    }
  },
};
