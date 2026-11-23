import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  findingsForUnattachedVolumes,
  findingsForOldSnapshots,
  OLD_SNAPSHOT_AGE_DAYS,
  UNATTACHED_EBS_CHECK_ID,
  OLD_SNAPSHOTS_CHECK_ID,
  unattachedEbsVolumesCheck,
} from "../unattached-ebs-volumes";
import {
  findingsForUnassociatedAddresses,
  UNASSOCIATED_EIP_CHECK_ID,
  unassociatedElasticIpsCheck,
} from "../unassociated-elastic-ips";
import {
  findingsForIdleNatGateways,
  isGatewayOldEnough,
  IDLE_NAT_CHECK_ID,
  idleNatGatewaysCheck,
} from "../idle-nat-gateways";
import {
  albMetricDimension,
  findingsForIdleAlbs,
  IDLE_ALB_CHECK_ID,
  idleApplicationLoadBalancersCheck,
} from "../idle-application-load-balancers";
import { CHECKS } from "../index";
import { isAccessDenied, permissionFailureFinding } from "../../aws-client";
import type { Volume, Snapshot, Address, NatGateway } from "@aws-sdk/client-ec2";
import type { LoadBalancer } from "@aws-sdk/client-elastic-load-balancing-v2";
import type { GetMetricDataCommand } from "@aws-sdk/client-cloudwatch";

/** Minimal GetMetricData fake: value per dimension value (missing → no datapoints). */
function fakeMetricData(valueFor: (dimensionValue: string) => number[]) {
  const calls: GetMetricDataCommand[] = [];
  return {
    calls,
    send: async (cmd: GetMetricDataCommand) => {
      calls.push(cmd);
      return {
        MetricDataResults: (cmd.input.MetricDataQueries ?? []).map((q) => ({
          Id: q.Id,
          StatusCode: "Complete",
          Values: valueFor(q.MetricStat?.Metric?.Dimensions?.[0]?.Value ?? ""),
        })),
      };
    },
  };
}

describe("cost check registry", () => {
  it("registers the EC2/ELB cost checks plus RDS, ECS and EKS (pillar=cost)", () => {
    const cost = CHECKS.filter((c) => c.pillar === "cost");
    assert.equal(cost.length, 4 + 6 + 4 + 4 + 4 + 2);
    assert.deepEqual(
      cost.filter((c) => !/^(rds|ecs|eks|ec2\.(idle-instances|stopped-instances-with-ebs|previous-generation-instances|oversized-instances)$)\.?/.test(c.id)).map((c) => c.id).sort(),
      [
        IDLE_ALB_CHECK_ID,
        IDLE_NAT_CHECK_ID,
        UNASSOCIATED_EIP_CHECK_ID,
        UNATTACHED_EBS_CHECK_ID,
        "ec2.gp2-volumes",
        "logs.never-expire-log-groups",
      ].sort()
    );
  });

  it("keeps the three security checks", () => {
    const security = CHECKS.filter((c) => c.pillar === "security");
    assert.equal(security.length, 3);
  });

  it("marks IAM and S3 as global and everything else as regional", () => {
    const scopes = Object.fromEntries(CHECKS.filter((c) => !/^(rds|ecs|eks|ec2\.(idle-instances|stopped-instances-with-ebs|previous-generation-instances|oversized-instances)$)\.?/.test(c.id)).map((c) => [c.id, c.scope]));
    assert.ok(CHECKS.filter((c) => /^(rds|ecs|eks|ec2\.(idle-instances|stopped-instances-with-ebs|previous-generation-instances|oversized-instances)$)\.?/.test(c.id)).every((c) => c.scope === "regional"));
    assert.deepEqual(scopes, {
      "iam.access-analyzer.active-findings": "regional",
      "s3.public-access-block": "global",
      "iam.root-mfa": "global",
      [UNATTACHED_EBS_CHECK_ID]: "regional",
      [UNASSOCIATED_EIP_CHECK_ID]: "regional",
      [IDLE_NAT_CHECK_ID]: "regional",
      [IDLE_ALB_CHECK_ID]: "regional",
      "ec2.gp2-volumes": "regional",
      "logs.never-expire-log-groups": "regional",
    });
  });
});

describe("unattached EBS volumes", () => {
  it("flags only state=available volumes", () => {
    const volumes = [
      { VolumeId: "vol-a", State: "available", Size: 100, VolumeType: "gp3" },
      { VolumeId: "vol-b", State: "in-use", Size: 50, VolumeType: "gp3" },
    ] as Volume[];
    const findings = findingsForUnattachedVolumes(
      volumes,
      "us-east-1",
      "111",
      UNATTACHED_EBS_CHECK_ID
    );
    assert.equal(findings.length, 1);
    assert.equal(findings[0].pillar, "cost");
    assert.match(findings[0].title, /vol-a/);
    assert.match(findings[0].fixGuidance, /does not delete/i);
  });

  it("flags snapshots older than the age threshold only", () => {
    const now = new Date("2026-10-05T00:00:00Z");
    const old = new Date(now.getTime() - (OLD_SNAPSHOT_AGE_DAYS + 5) * 86400000);
    const recent = new Date(now.getTime() - 10 * 86400000);
    const snaps = [
      { SnapshotId: "snap-old", StartTime: old, VolumeSize: 50 },
      { SnapshotId: "snap-new", StartTime: recent, VolumeSize: 50 },
    ] as Snapshot[];
    const findings = findingsForOldSnapshots(
      snaps,
      "us-east-1",
      "111",
      OLD_SNAPSHOTS_CHECK_ID,
      now
    );
    assert.equal(findings.length, 1);
    assert.equal(findings[0].severity, "low");
    const ev = findings[0].evidence as { summary: string };
    assert.match(ev.summary, /Age alone|does not prove/i);
  });

  it("returns fixture findings when useFixtures", async () => {
    const out = await unattachedEbsVolumesCheck.run({
      region: "us-east-1",
      useFixtures: true,
    });
    assert.ok(out.some((f) => f.checkId === UNATTACHED_EBS_CHECK_ID));
  });
});

describe("unassociated Elastic IPs", () => {
  it("flags addresses without AssociationId", () => {
    const addresses = [
      { PublicIp: "1.1.1.1", AllocationId: "eipalloc-a", AssociationId: undefined },
      { PublicIp: "2.2.2.2", AllocationId: "eipalloc-b", AssociationId: "eipassoc-b" },
    ] as Address[];
    const findings = findingsForUnassociatedAddresses(
      addresses,
      "us-east-1",
      "111",
      UNASSOCIATED_EIP_CHECK_ID
    );
    assert.equal(findings.length, 1);
    assert.match(findings[0].title, /1\.1\.1\.1/);
    assert.equal(findings[0].pillar, "cost");
  });

  it("returns fixture findings when useFixtures", async () => {
    const out = await unassociatedElasticIpsCheck.run({
      region: "us-east-1",
      useFixtures: true,
    });
    assert.ok(out.some((f) => f.checkId === UNASSOCIATED_EIP_CHECK_ID));
  });
});

describe("idle NAT gateways", () => {
  it("skips gateways younger than the lookback window", () => {
    const start = new Date("2026-09-21T00:00:00Z");
    const young: NatGateway = {
      NatGatewayId: "nat-young",
      State: "available",
      CreateTime: new Date("2026-09-25T00:00:00Z"),
    };
    assert.equal(isGatewayOldEnough(young, start), false);
    assert.equal(
      isGatewayOldEnough(
        { ...young, CreateTime: new Date("2026-09-01T00:00:00Z") },
        start
      ),
      true
    );
  });

  it("flags NAT gateways with zero traffic bytes", async () => {
    const start = new Date("2026-09-21T00:00:00Z");
    const end = new Date("2026-10-05T00:00:00Z");
    const nats: NatGateway[] = [
      {
        NatGatewayId: "nat-idle",
        State: "available",
        CreateTime: new Date("2026-08-01T00:00:00Z"),
        SubnetId: "subnet-1",
      },
      {
        NatGatewayId: "nat-busy",
        State: "available",
        CreateTime: new Date("2026-08-01T00:00:00Z"),
      },
    ];

    const cw = fakeMetricData((id) => (id === "nat-busy" ? [1000] : []));

    const findings = await findingsForIdleNatGateways(nats, {
      region: "us-east-1",
      accountId: "111",
      checkId: IDLE_NAT_CHECK_ID,
      cw: cw as never,
      start,
      end,
      lookbackDays: 14,
    });
    assert.equal(findings.length, 1);
    assert.match(findings[0].title, /nat-idle/);
    assert.match(
      (findings[0].evidence as { summary: string }).summary,
      /BytesOutToDestination/
    );
    // Both gateways × both metrics in ONE GetMetricData call.
    assert.equal(cw.calls.length, 1);
    assert.equal(cw.calls[0].input.MetricDataQueries?.length, 4);
  });

  it("returns fixture findings when useFixtures", async () => {
    const out = await idleNatGatewaysCheck.run({ region: "us-east-1", useFixtures: true });
    assert.ok(out.some((f) => f.checkId === IDLE_NAT_CHECK_ID));
  });
});

describe("idle Application Load Balancers", () => {
  it("parses the CloudWatch LoadBalancer dimension from the ARN", () => {
    const arn =
      "arn:aws:elasticloadbalancing:us-east-1:123:loadbalancer/app/my-alb/50dc6c495c0c9188";
    assert.equal(albMetricDimension(arn), "app/my-alb/50dc6c495c0c9188");
  });

  it("flags ALBs with zero registered targets", async () => {
    const start = new Date("2026-09-21T00:00:00Z");
    const end = new Date("2026-10-05T00:00:00Z");
    const lbs: LoadBalancer[] = [
      {
        LoadBalancerArn:
          "arn:aws:elasticloadbalancing:us-east-1:111:loadbalancer/app/idle-alb/abc",
        LoadBalancerName: "idle-alb",
        Type: "application",
        CreatedTime: new Date("2026-08-01T00:00:00Z"),
      },
    ];

    const elbv2 = {
      send: async (cmd: { constructor: { name: string } }) => {
        if (cmd.constructor.name === "DescribeTargetGroupsCommand") {
          return { TargetGroups: [{ TargetGroupArn: "arn:aws:elasticloadbalancing:us-east-1:111:targetgroup/tg/xyz" }] };
        }
        if (cmd.constructor.name === "DescribeTargetHealthCommand") {
          return { TargetHealthDescriptions: [] };
        }
        return {};
      },
    };
    const cw = fakeMetricData(() => []);

    const findings = await findingsForIdleAlbs(lbs, {
      region: "us-east-1",
      accountId: "111",
      checkId: IDLE_ALB_CHECK_ID,
      elbv2: elbv2 as never,
      cw: cw as never,
      start,
      end,
      lookbackDays: 14,
    });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].id, "alb-idle-us-east-1-idle-alb");
    assert.match(findings[0].title, /idle-alb/);
    assert.match(
      (findings[0].evidence as { summary: string }).summary,
      /zero registered targets|RequestCount/
    );
  });

  it("does not flag ALBs with targets and traffic", async () => {
    const start = new Date("2026-09-21T00:00:00Z");
    const end = new Date("2026-10-05T00:00:00Z");
    const lbs: LoadBalancer[] = [
      {
        LoadBalancerArn:
          "arn:aws:elasticloadbalancing:us-east-1:111:loadbalancer/app/busy-alb/abc",
        LoadBalancerName: "busy-alb",
        Type: "application",
        CreatedTime: new Date("2026-08-01T00:00:00Z"),
      },
    ];
    const elbv2 = {
      send: async (cmd: { constructor: { name: string } }) => {
        if (cmd.constructor.name === "DescribeTargetGroupsCommand") {
          return { TargetGroups: [{ TargetGroupArn: "arn:tg" }] };
        }
        return {
          TargetHealthDescriptions: [{ Target: { Id: "i-1" } }],
        };
      },
    };
    const cw = fakeMetricData(() => [40, 2]);
    const findings = await findingsForIdleAlbs(lbs, {
      region: "us-east-1",
      accountId: "111",
      checkId: IDLE_ALB_CHECK_ID,
      elbv2: elbv2 as never,
      cw: cw as never,
      start,
      end,
      lookbackDays: 14,
    });
    assert.equal(findings.length, 0);
  });

  it("returns fixture findings when useFixtures", async () => {
    const out = await idleApplicationLoadBalancersCheck.run({
      region: "us-east-1",
      useFixtures: true,
    });
    assert.ok(out.some((f) => f.checkId === IDLE_ALB_CHECK_ID));
  });
});

describe("fail closed on missing permissions", () => {
  it("detects AccessDenied-style errors", () => {
    assert.equal(isAccessDenied({ name: "AccessDenied", message: "nope" }), true);
    assert.equal(
      isAccessDenied({ name: "UnauthorizedOperation", message: "not authorized" }),
      true
    );
    assert.equal(isAccessDenied(new Error("throttled")), false);
  });

  it("builds a clear permission finding with required actions", () => {
    const f = permissionFailureFinding({
      checkId: "ec2.idle-nat-gateways",
      name: "Idle NAT gateways",
      pillar: "cost",
      region: "us-east-1",
      accountId: "111",
      err: new Error("AccessDenied"),
      requiredActions: ["ec2:DescribeNatGateways", "cloudwatch:GetMetricData"],
    });
    assert.equal(f.severity, "info");
    assert.equal(f.id, "perm-ec2.idle-nat-gateways-us-east-1");
    assert.match(f.fixGuidance, /ec2:DescribeNatGateways/);
    assert.match(f.fixGuidance, /never deletes/i);
  });
});
