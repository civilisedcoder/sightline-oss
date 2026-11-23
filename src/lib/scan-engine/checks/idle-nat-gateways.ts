import {
  EC2Client,
  DescribeNatGatewaysCommand,
  type NatGateway,
} from "@aws-sdk/client-ec2";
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

export const IDLE_NAT_CHECK_ID = "ec2.idle-nat-gateways";

export const IDLE_NAT_ACTIONS = [
  "ec2:DescribeNatGateways",
  "cloudwatch:GetMetricData",
] as const;

/** CloudWatch metrics summed to decide whether a NAT gateway carried traffic. */
export const NAT_TRAFFIC_METRICS = ["BytesOutToDestination", "BytesInFromSource"] as const;

/** Daily period, Sum statistic — unchanged from the GetMetricStatistics version. */
export const NAT_METRIC_PERIOD_SECONDS = 86400;

/** GetMetricData queries for one NAT gateway (one per traffic metric). */
export function natTrafficQueries(natGatewayId: string): MetricSumQuery[] {
  return NAT_TRAFFIC_METRICS.map((metricName) => ({
    key: `${natGatewayId}:${metricName}`,
    namespace: "AWS/NATGateway",
    metricName,
    dimensions: [{ Name: "NatGatewayId", Value: natGatewayId }],
    period: NAT_METRIC_PERIOD_SECONDS,
  }));
}

/**
 * Idle criteria (documented, read-only):
 * A NAT gateway in state=available is idle when the sum of CloudWatch metrics
 * BytesOutToDestination and BytesInFromSource over the last IDLE_LOOKBACK_DAYS
 * is 0 (missing datapoints count as 0). Gateways younger than the lookback
 * window are skipped so we do not flag brand-new gateways.
 *
 * Metrics for every candidate gateway are fetched in batched GetMetricData
 * calls (up to 500 queries per call) via getMetricSums.
 */
export async function sumNatTrafficBytesBatch(
  cw: Pick<CloudWatchClient, "send">,
  natGatewayIds: string[],
  start: Date,
  end: Date
): Promise<Map<string, number>> {
  const sums = await getMetricSums(
    cw,
    natGatewayIds.flatMap((id) => natTrafficQueries(id)),
    start,
    end
  );
  const totals = new Map<string, number>();
  for (const id of natGatewayIds) {
    let total = 0;
    for (const metricName of NAT_TRAFFIC_METRICS) {
      total += sums.get(`${id}:${metricName}`) ?? 0;
    }
    totals.set(id, total);
  }
  return totals;
}

export function isGatewayOldEnough(nat: NatGateway, start: Date): boolean {
  const created = nat.CreateTime;
  if (!created) return true;
  return created.getTime() <= start.getTime();
}

export async function findingsForIdleNatGateways(
  nats: NatGateway[],
  opts: {
    region: string;
    accountId: string;
    checkId: string;
    cw: Pick<CloudWatchClient, "send">;
    start: Date;
    end: Date;
    lookbackDays: number;
  }
): Promise<Finding[]> {
  const candidates = nats.filter(
    (nat): nat is NatGateway & { NatGatewayId: string } =>
      nat.State === "available" &&
      Boolean(nat.NatGatewayId) &&
      isGatewayOldEnough(nat, opts.start)
  );
  if (candidates.length === 0) return [];

  const ids = [...new Set(candidates.map((n) => n.NatGatewayId))];
  const traffic = await sumNatTrafficBytesBatch(opts.cw, ids, opts.start, opts.end);

  const findings: Finding[] = [];
  for (const nat of candidates) {
    const bytes = traffic.get(nat.NatGatewayId) ?? 0;
    if (bytes > 0) continue;

    const id = nat.NatGatewayId;
    findings.push({
      id: `nat-idle-${id}`,
      title: `Idle NAT gateway: ${id}`,
      severity: "medium",
      pillar: "cost",
      resourceArn: `arn:aws:ec2:${opts.region}:${opts.accountId}:natgateway/${id}`,
      resourceType: "AWS::EC2::NatGateway",
      region: opts.region,
      accountId: opts.accountId,
      evidence: {
        summary: `NAT gateway ${id} is available but BytesOutToDestination + BytesInFromSource summed to 0 over the last ${opts.lookbackDays} days (CloudWatch AWS/NATGateway). NAT gateways are billed per hour and per GB processed.`,
        raw: {
          NatGatewayId: id,
          State: nat.State,
          SubnetId: nat.SubnetId,
          VpcId: nat.VpcId,
          CreateTime: nat.CreateTime?.toISOString?.() ?? nat.CreateTime,
          lookbackDays: opts.lookbackDays,
          trafficBytesSum: bytes,
          metrics: [...NAT_TRAFFIC_METRICS],
        },
      },
      fixGuidance:
        "Confirm no private subnets still need outbound internet via this NAT. If unused, delete the NAT gateway (and release its Elastic IP if unneeded). Sightline does not delete resources.",
      status: "open",
      checkId: opts.checkId,
    });
  }
  return findings;
}

export const idleNatGatewaysCheck: Check = {
  id: IDLE_NAT_CHECK_ID,
  name: "Idle NAT gateways",
  pillar: "cost",
  scope: "regional",
  description:
    "Flags NAT gateways with zero CloudWatch BytesOutToDestination + BytesInFromSource over a 14-day lookback (read-only).",

  async run(ctx: ScanContext): Promise<Finding[]> {
    if (ctx.useFixtures) {
      return FIXTURE_FINDINGS.filter((f) => f.checkId === this.id);
    }

    const region = ctx.region;
    const accountId = ctx.accountId ?? "unknown";
    const ec2 = new EC2Client(awsConfig(clientOpts(region, ctx.credentials)));
    const cw = new CloudWatchClient(awsConfig(clientOpts(region, ctx.credentials)));
    const { start, end } = lookbackWindow(IDLE_LOOKBACK_DAYS);

    const nats: NatGateway[] = [];
    try {
      let nextToken: string | undefined;
      do {
        const page = await ec2.send(
          new DescribeNatGatewaysCommand({
            Filter: [{ Name: "state", Values: ["available"] }],
            NextToken: nextToken,
          })
        );
        nats.push(...(page.NatGateways ?? []));
        nextToken = page.NextToken;
      } while (nextToken);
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
            requiredActions: [...IDLE_NAT_ACTIONS],
          }),
        ];
      }
      throw err;
    }

    try {
      return await findingsForIdleNatGateways(nats, {
        region,
        accountId,
        checkId: this.id,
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
            requiredActions: [...IDLE_NAT_ACTIONS],
          }),
        ];
      }
      throw err;
    }
  },
};
