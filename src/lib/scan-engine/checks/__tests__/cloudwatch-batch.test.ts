/**
 * GetMetricData batching: proves the idle NAT / idle ALB checks make the same
 * decisions (same thresholds, same findings) as the previous per-resource
 * GetMetricStatistics implementation, while issuing ≤ ceil(n/500) calls.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  GetMetricDataCommand,
  GetMetricStatisticsCommand,
} from "@aws-sdk/client-cloudwatch";
import type { NatGateway } from "@aws-sdk/client-ec2";
import type { LoadBalancer } from "@aws-sdk/client-elastic-load-balancing-v2";
import {
  GET_METRIC_DATA_MAX_QUERIES,
  getMetricSums,
  type MetricSumQuery,
} from "../../cloudwatch-batch";
import { isAccessDenied, IDLE_LOOKBACK_DAYS } from "../../aws-client";
import {
  findingsForIdleNatGateways,
  isGatewayOldEnough,
  IDLE_NAT_ACTIONS,
  IDLE_NAT_CHECK_ID,
  NAT_METRIC_PERIOD_SECONDS,
} from "../idle-nat-gateways";
import {
  albMetricDimension,
  findingsForIdleAlbs,
  IDLE_ALB_ACTIONS,
  IDLE_ALB_CHECK_ID,
  ALB_METRIC_PERIOD_SECONDS,
} from "../idle-application-load-balancers";

const START = new Date("2026-09-21T00:00:00Z");
const END = new Date("2026-10-05T00:00:00Z");
const OLD = new Date("2026-08-01T00:00:00Z");
const YOUNG = new Date("2026-09-30T00:00:00Z");

/**
 * Fake CloudWatch backed by a datapoint store. Answers BOTH the legacy
 * GetMetricStatistics API and GetMetricData from the same data, and records
 * every command so tests can count calls.
 */
class FakeCloudWatch {
  readonly commands: unknown[] = [];
  constructor(
    private readonly store: Map<string, number[]>,
    private readonly pageSize = Number.POSITIVE_INFINITY
  ) {}

  static key(namespace: string, metric: string, dimValue: string) {
    return `${namespace}|${metric}|${dimValue}`;
  }

  get metricDataCalls(): GetMetricDataCommand[] {
    return this.commands.filter(
      (c): c is GetMetricDataCommand => c instanceof GetMetricDataCommand
    );
  }

  get metricStatisticsCalls(): GetMetricStatisticsCommand[] {
    return this.commands.filter(
      (c): c is GetMetricStatisticsCommand => c instanceof GetMetricStatisticsCommand
    );
  }

  async send(cmd: unknown): Promise<unknown> {
    this.commands.push(cmd);
    if (cmd instanceof GetMetricStatisticsCommand) {
      const i = cmd.input;
      assert.deepEqual(i.Statistics, ["Sum"]);
      const values =
        this.store.get(
          FakeCloudWatch.key(i.Namespace!, i.MetricName!, i.Dimensions![0].Value!)
        ) ?? [];
      return { Datapoints: values.map((v) => ({ Sum: v })) };
    }
    if (cmd instanceof GetMetricDataCommand) {
      const i = cmd.input;
      assert.ok((i.MetricDataQueries?.length ?? 0) <= GET_METRIC_DATA_MAX_QUERIES);
      const page = i.NextToken ? Number(i.NextToken) : 0;
      let more = false;
      const results = (i.MetricDataQueries ?? []).map((q) => {
        const m = q.MetricStat!.Metric!;
        assert.equal(q.MetricStat!.Stat, "Sum");
        const all =
          this.store.get(
            FakeCloudWatch.key(m.Namespace!, m.MetricName!, m.Dimensions![0].Value!)
          ) ?? [];
        if (!Number.isFinite(this.pageSize)) {
          return { Id: q.Id, StatusCode: "Complete", Values: all };
        }
        const from = page * this.pageSize;
        const slice = all.slice(from, from + this.pageSize);
        if (all.length > from + this.pageSize) more = true;
        return {
          Id: q.Id,
          StatusCode: more ? "PartialData" : "Complete",
          Values: slice,
        };
      });
      return {
        MetricDataResults: results,
        NextToken: more ? String(page + 1) : undefined,
      };
    }
    throw new Error(`unexpected command ${String(cmd)}`);
  }
}

// ── Reference: the pre-batching implementation (per-resource GetMetricStatistics) ──

async function legacySumNat(cw: FakeCloudWatch, id: string): Promise<number> {
  let total = 0;
  for (const metricName of ["BytesOutToDestination", "BytesInFromSource"]) {
    const res = (await cw.send(
      new GetMetricStatisticsCommand({
        Namespace: "AWS/NATGateway",
        MetricName: metricName,
        Dimensions: [{ Name: "NatGatewayId", Value: id }],
        StartTime: START,
        EndTime: END,
        Period: 86400,
        Statistics: ["Sum"],
      })
    )) as { Datapoints?: { Sum?: number }[] };
    for (const p of res.Datapoints ?? []) total += p.Sum ?? 0;
  }
  return total;
}

async function legacyIdleNatIds(cw: FakeCloudWatch, nats: NatGateway[]) {
  const out: { id: string; bytes: number }[] = [];
  for (const nat of nats) {
    if (nat.State !== "available" || !nat.NatGatewayId) continue;
    if (!isGatewayOldEnough(nat, START)) continue;
    const bytes = await legacySumNat(cw, nat.NatGatewayId);
    if (bytes > 0) continue;
    out.push({ id: nat.NatGatewayId, bytes });
  }
  return out;
}

async function legacySumAlb(cw: FakeCloudWatch, dim: string): Promise<number> {
  const res = (await cw.send(
    new GetMetricStatisticsCommand({
      Namespace: "AWS/ApplicationELB",
      MetricName: "RequestCount",
      Dimensions: [{ Name: "LoadBalancer", Value: dim }],
      StartTime: START,
      EndTime: END,
      Period: 86400,
      Statistics: ["Sum"],
    })
  )) as { Datapoints?: { Sum?: number }[] };
  return (res.Datapoints ?? []).reduce((a, p) => a + (p.Sum ?? 0), 0);
}

async function legacyIdleAlbs(
  cw: FakeCloudWatch,
  lbs: LoadBalancer[],
  targets: Record<string, number>
) {
  const out: { name: string; registered: number; requestCount: number; reasons: number }[] = [];
  for (const lb of lbs) {
    if (lb.Type !== "application" || !lb.LoadBalancerArn || !lb.LoadBalancerName) continue;
    const created = lb.CreatedTime;
    const oldEnough = !created || created.getTime() <= START.getTime();
    const registered = targets[lb.LoadBalancerArn] ?? 0;
    const dim = albMetricDimension(lb.LoadBalancerArn);
    let requestCount = 0;
    if (dim && oldEnough) requestCount = await legacySumAlb(cw, dim);
    const noTargets = registered === 0;
    const noRequests = oldEnough && requestCount === 0;
    if (!noTargets && !noRequests) continue;
    out.push({
      name: lb.LoadBalancerName,
      registered,
      requestCount,
      reasons: Number(noTargets) + Number(noRequests),
    });
  }
  return out;
}

/** ELBv2 fake: one target group per LB, `targets[arn]` registered targets. */
function fakeElbv2(targets: Record<string, number>) {
  return {
    send: async (cmd: { constructor: { name: string }; input: Record<string, string> }) => {
      if (cmd.constructor.name === "DescribeTargetGroupsCommand") {
        return { TargetGroups: [{ TargetGroupArn: `tg|${cmd.input.LoadBalancerArn}` }] };
      }
      if (cmd.constructor.name === "DescribeTargetHealthCommand") {
        const arn = cmd.input.TargetGroupArn.slice(3);
        return {
          TargetHealthDescriptions: Array.from({ length: targets[arn] ?? 0 }, (_, i) => ({
            Target: { Id: `i-${i}` },
          })),
        };
      }
      return {};
    },
  };
}

describe("getMetricSums (batched GetMetricData)", () => {
  const q = (i: number): MetricSumQuery => ({
    key: `k${i}`,
    namespace: "AWS/NATGateway",
    metricName: "BytesInFromSource",
    dimensions: [{ Name: "NatGatewayId", Value: `nat-${i}` }],
    period: 86400,
  });

  it("splits 1200 queries into 500 + 500 + 200 calls with unique ids", async () => {
    const store = new Map<string, number[]>();
    for (let i = 0; i < 1200; i++) {
      store.set(FakeCloudWatch.key("AWS/NATGateway", "BytesInFromSource", `nat-${i}`), [i, 1]);
    }
    const cw = new FakeCloudWatch(store);
    const sums = await getMetricSums(cw as never, Array.from({ length: 1200 }, (_, i) => q(i)), START, END);
    assert.deepEqual(
      cw.metricDataCalls.map((c) => c.input.MetricDataQueries?.length),
      [500, 500, 200]
    );
    for (const call of cw.metricDataCalls) {
      const ids = call.input.MetricDataQueries!.map((m) => m.Id!);
      assert.equal(new Set(ids).size, ids.length);
      for (const id of ids) assert.match(id, /^[a-z][a-zA-Z0-9_]*$/);
      assert.equal(call.input.StartTime, START);
      assert.equal(call.input.EndTime, END);
    }
    assert.equal(sums.size, 1200);
    assert.equal(sums.get("k0"), 1);
    assert.equal(sums.get("k1199"), 1200);
  });

  it("follows NextToken and sums values across pages", async () => {
    const store = new Map([
      [FakeCloudWatch.key("AWS/NATGateway", "BytesInFromSource", "nat-0"), [1, 2, 3, 4, 5]],
    ]);
    const cw = new FakeCloudWatch(store, 2);
    const sums = await getMetricSums(cw as never, [q(0)], START, END);
    assert.equal(sums.get("k0"), 15);
    assert.equal(cw.metricDataCalls.length, 3);
  });

  it("returns 0 for metrics with no datapoints (same as empty Datapoints)", async () => {
    const cw = new FakeCloudWatch(new Map());
    const sums = await getMetricSums(cw as never, [q(7)], START, END);
    assert.equal(sums.get("k7"), 0);
  });

  it("makes no call when there are no queries", async () => {
    const cw = new FakeCloudWatch(new Map());
    const sums = await getMetricSums(cw as never, [], START, END);
    assert.equal(sums.size, 0);
    assert.equal(cw.commands.length, 0);
  });

  it("throws on InternalError instead of reading the metric as 0 (no false idle)", async () => {
    const cw = {
      send: async (cmd: GetMetricDataCommand) => ({
        MetricDataResults: cmd.input.MetricDataQueries!.map((m) => ({
          Id: m.Id,
          StatusCode: "InternalError",
          Values: [],
        })),
      }),
    };
    await assert.rejects(getMetricSums(cw as never, [q(1)], START, END), /InternalError/);
  });

  it("maps Forbidden to an access-denied error so checks fail closed", async () => {
    const cw = {
      send: async (cmd: GetMetricDataCommand) => ({
        MetricDataResults: cmd.input.MetricDataQueries!.map((m) => ({
          Id: m.Id,
          StatusCode: "Forbidden",
          Messages: [{ Code: "Forbidden", Value: "no access" }],
        })),
      }),
    };
    await assert.rejects(getMetricSums(cw as never, [q(1)], START, END), (err) => {
      assert.equal(isAccessDenied(err), true);
      return true;
    });
  });
});

describe("idle NAT gateways: GetMetricData matches GetMetricStatistics", () => {
  const nats: NatGateway[] = [
    { NatGatewayId: "nat-zero", State: "available", CreateTime: OLD },
    { NatGatewayId: "nat-out-only", State: "available", CreateTime: OLD },
    { NatGatewayId: "nat-in-only", State: "available", CreateTime: OLD },
    { NatGatewayId: "nat-young-zero", State: "available", CreateTime: YOUNG },
    { NatGatewayId: "nat-no-createtime", State: "available" },
    { NatGatewayId: "nat-deleting", State: "deleting", CreateTime: OLD },
    { State: "available", CreateTime: OLD },
    { NatGatewayId: "nat-explicit-zeros", State: "available", CreateTime: OLD },
    { NatGatewayId: "nat-tiny", State: "available", CreateTime: OLD },
  ];
  const store = new Map<string, number[]>([
    [FakeCloudWatch.key("AWS/NATGateway", "BytesOutToDestination", "nat-out-only"), [0, 0, 512]],
    [FakeCloudWatch.key("AWS/NATGateway", "BytesInFromSource", "nat-in-only"), [7]],
    [FakeCloudWatch.key("AWS/NATGateway", "BytesOutToDestination", "nat-explicit-zeros"), [0, 0, 0]],
    [FakeCloudWatch.key("AWS/NATGateway", "BytesInFromSource", "nat-explicit-zeros"), [0]],
    [FakeCloudWatch.key("AWS/NATGateway", "BytesInFromSource", "nat-tiny"), [0.5]],
  ]);

  it("flags exactly the same gateways with the same byte sums", async () => {
    const legacy = await legacyIdleNatIds(new FakeCloudWatch(store), nats);
    const cw = new FakeCloudWatch(store);
    const batched = await findingsForIdleNatGateways(nats, {
      region: "eu-west-1",
      accountId: "111",
      checkId: IDLE_NAT_CHECK_ID,
      cw: cw as never,
      start: START,
      end: END,
      lookbackDays: IDLE_LOOKBACK_DAYS,
    });
    assert.deepEqual(
      batched.map((f) => f.title.replace("Idle NAT gateway: ", "")),
      legacy.map((l) => l.id)
    );
    assert.deepEqual(
      legacy.map((l) => l.id),
      ["nat-zero", "nat-no-createtime", "nat-explicit-zeros"]
    );
    for (const f of batched) {
      const raw = (f.evidence as { raw: { trafficBytesSum: number; lookbackDays: number } }).raw;
      assert.equal(raw.trafficBytesSum, 0);
      assert.equal(raw.lookbackDays, 14);
      assert.equal(f.region, "eu-west-1");
    }
    // 6 eligible gateways × 2 metrics = 12 queries, one call, no GetMetricStatistics.
    assert.equal(cw.metricStatisticsCalls.length, 0);
    assert.equal(cw.metricDataCalls.length, 1);
    const queries = cw.metricDataCalls[0].input.MetricDataQueries!;
    assert.equal(queries.length, 12);
    for (const query of queries) {
      assert.equal(query.MetricStat!.Period, NAT_METRIC_PERIOD_SECONDS);
      assert.equal(query.MetricStat!.Period, 86400);
      assert.equal(query.MetricStat!.Stat, "Sum");
      assert.equal(query.MetricStat!.Metric!.Namespace, "AWS/NATGateway");
    }
  });

  it("batches 300 gateways (600 queries) into 2 GetMetricData calls instead of 600", async () => {
    const many: NatGateway[] = Array.from({ length: 300 }, (_, i) => ({
      NatGatewayId: `nat-${i}`,
      State: "available",
      CreateTime: OLD,
    }));
    const busyStore = new Map<string, number[]>();
    for (let i = 0; i < 300; i += 2) {
      busyStore.set(FakeCloudWatch.key("AWS/NATGateway", "BytesInFromSource", `nat-${i}`), [10]);
    }
    const legacyCw = new FakeCloudWatch(busyStore);
    const legacy = await legacyIdleNatIds(legacyCw, many);
    const cw = new FakeCloudWatch(busyStore);
    const batched = await findingsForIdleNatGateways(many, {
      region: "us-east-1",
      accountId: "111",
      checkId: IDLE_NAT_CHECK_ID,
      cw: cw as never,
      start: START,
      end: END,
      lookbackDays: 14,
    });
    assert.equal(legacyCw.metricStatisticsCalls.length, 600);
    assert.deepEqual(cw.metricDataCalls.map((c) => c.input.MetricDataQueries!.length), [500, 100]);
    assert.equal(batched.length, 150);
    assert.deepEqual(
      batched.map((f) => f.id),
      legacy.map((l) => `nat-idle-${l.id}`)
    );
  });

  it("skips CloudWatch entirely when no gateway is eligible", async () => {
    const cw = new FakeCloudWatch(new Map());
    const out = await findingsForIdleNatGateways(
      [{ NatGatewayId: "nat-young", State: "available", CreateTime: YOUNG }],
      { region: "us-east-1", accountId: "1", checkId: IDLE_NAT_CHECK_ID, cw: cw as never, start: START, end: END, lookbackDays: 14 }
    );
    assert.equal(out.length, 0);
    assert.equal(cw.commands.length, 0);
  });

  it("requires cloudwatch:GetMetricData (not GetMetricStatistics)", () => {
    assert.ok(IDLE_NAT_ACTIONS.includes("cloudwatch:GetMetricData" as never));
    assert.ok(!(IDLE_NAT_ACTIONS as readonly string[]).includes("cloudwatch:GetMetricStatistics"));
  });
});

describe("idle ALBs: GetMetricData matches GetMetricStatistics", () => {
  const arn = (name: string, region = "us-east-1") =>
    `arn:aws:elasticloadbalancing:${region}:111:loadbalancer/app/${name}/abc123`;
  const lbs: LoadBalancer[] = [
    { LoadBalancerArn: arn("no-targets-busy"), LoadBalancerName: "no-targets-busy", Type: "application", CreatedTime: OLD },
    { LoadBalancerArn: arn("targets-no-traffic"), LoadBalancerName: "targets-no-traffic", Type: "application", CreatedTime: OLD },
    { LoadBalancerArn: arn("targets-busy"), LoadBalancerName: "targets-busy", Type: "application", CreatedTime: OLD },
    { LoadBalancerArn: arn("no-targets-no-traffic"), LoadBalancerName: "no-targets-no-traffic", Type: "application", CreatedTime: OLD },
    { LoadBalancerArn: arn("young-targets"), LoadBalancerName: "young-targets", Type: "application", CreatedTime: YOUNG },
    { LoadBalancerArn: arn("young-no-targets"), LoadBalancerName: "young-no-targets", Type: "application", CreatedTime: YOUNG },
    { LoadBalancerArn: "arn:aws:elasticloadbalancing:us-east-1:111:odd/format", LoadBalancerName: "no-dim", Type: "application", CreatedTime: OLD },
    { LoadBalancerArn: arn("network"), LoadBalancerName: "network", Type: "network", CreatedTime: OLD },
    { LoadBalancerArn: arn("no-created"), LoadBalancerName: "no-created", Type: "application" },
  ];
  const targets: Record<string, number> = {
    [arn("targets-no-traffic")]: 2,
    [arn("targets-busy")]: 3,
    [arn("young-targets")]: 1,
    "arn:aws:elasticloadbalancing:us-east-1:111:odd/format": 1,
    [arn("no-created")]: 1,
  };
  const store = new Map<string, number[]>([
    [FakeCloudWatch.key("AWS/ApplicationELB", "RequestCount", "app/no-targets-busy/abc123"), [50]],
    [FakeCloudWatch.key("AWS/ApplicationELB", "RequestCount", "app/targets-busy/abc123"), [1, 0, 3]],
    [FakeCloudWatch.key("AWS/ApplicationELB", "RequestCount", "app/young-targets/abc123"), [0]],
  ]);

  it("flags exactly the same ALBs with the same reasons and counts", async () => {
    const legacy = await legacyIdleAlbs(new FakeCloudWatch(store), lbs, targets);
    const cw = new FakeCloudWatch(store);
    const batched = await findingsForIdleAlbs(lbs, {
      region: "us-east-1",
      accountId: "111",
      checkId: IDLE_ALB_CHECK_ID,
      elbv2: fakeElbv2(targets) as never,
      cw: cw as never,
      start: START,
      end: END,
      lookbackDays: IDLE_LOOKBACK_DAYS,
    });
    const view = batched.map((f) => {
      const raw = (f.evidence as {
        raw: { LoadBalancerName: string; registeredTargetCount: number; requestCountSum: number; reasons: string[] };
      }).raw;
      return {
        name: raw.LoadBalancerName,
        registered: raw.registeredTargetCount,
        requestCount: raw.requestCountSum,
        reasons: raw.reasons.length,
      };
    });
    assert.deepEqual(view, legacy);
    assert.deepEqual(
      legacy.map((l) => l.name),
      // "no-dim" (ARN without loadbalancer/) is flagged by both versions: the
      // pre-existing rule treats an unreadable RequestCount as 0. Preserved as-is;
      // real ALB ARNs always carry the loadbalancer/ segment.
      ["no-targets-busy", "targets-no-traffic", "no-targets-no-traffic", "young-no-targets", "no-dim", "no-created"]
    );
    assert.equal(cw.metricStatisticsCalls.length, 0);
    assert.equal(cw.metricDataCalls.length, 1);
    const queries = cw.metricDataCalls[0].input.MetricDataQueries!;
    // Old enough with a parseable dimension: 4 old ALBs + no-created = 5.
    assert.equal(queries.length, 5);
    for (const query of queries) {
      assert.equal(query.MetricStat!.Period, ALB_METRIC_PERIOD_SECONDS);
      assert.equal(query.MetricStat!.Period, 86400);
      assert.equal(query.MetricStat!.Stat, "Sum");
      assert.equal(query.MetricStat!.Metric!.MetricName, "RequestCount");
    }
  });

  it("batches 501 ALBs into 2 GetMetricData calls", async () => {
    const many: LoadBalancer[] = Array.from({ length: 501 }, (_, i) => ({
      LoadBalancerArn: arn(`alb-${i}`),
      LoadBalancerName: `alb-${i}`,
      Type: "application",
      CreatedTime: OLD,
    }));
    const allTargets = Object.fromEntries(many.map((lb) => [lb.LoadBalancerArn!, 1]));
    const cw = new FakeCloudWatch(new Map());
    const out = await findingsForIdleAlbs(many, {
      region: "eu-central-1",
      accountId: "111",
      checkId: IDLE_ALB_CHECK_ID,
      elbv2: fakeElbv2(allTargets) as never,
      cw: cw as never,
      start: START,
      end: END,
      lookbackDays: 14,
    });
    assert.deepEqual(cw.metricDataCalls.map((c) => c.input.MetricDataQueries!.length), [500, 1]);
    assert.equal(out.length, 501);
    assert.ok(out.every((f) => f.id.startsWith("alb-idle-eu-central-1-")));
  });

  it("requires cloudwatch:GetMetricData (not GetMetricStatistics)", () => {
    assert.ok((IDLE_ALB_ACTIONS as readonly string[]).includes("cloudwatch:GetMetricData"));
    assert.ok(!(IDLE_ALB_ACTIONS as readonly string[]).includes("cloudwatch:GetMetricStatistics"));
  });
});
