import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { DBInstance, DBSnapshot } from "@aws-sdk/client-rds";
import type { Cluster as EcsCluster, Service } from "@aws-sdk/client-ecs";
import type { Cluster as EksCluster, Nodegroup } from "@aws-sdk/client-eks";
import {
  findingsForStoppedInstances,
  findingsForIdleInstances,
  findingsForOldManualSnapshots,
  findingsForPreviousGenClasses,
  findingsForGp2Storage,
  findingsForMultiAzNonProd,
  rdsStorageMonthly,
  RDS_CHECKS,
} from "../rds";
import { findingsForZeroDesiredWithLb, findingsForFargateSpot, findingsForEmptyClusters as ecsEmpty, findingsForOverprovisioned, ECS_CHECKS } from "../ecs";
import { findingsForEmptyClusters as eksEmpty, findingsForExtendedSupport, findingsForIdleNodegroups, findingsForPrevGenNodegroups, EKS_CHECKS } from "../eks";
import { isNonProd, previousGenFamily } from "../_helpers";
import { findingToCostOpportunity } from "../../enrich-opportunities";
import { getMetricAggregates } from "../../cloudwatch-batch";
import { isAccessDenied } from "../../aws-client";

const ACCT = "123456789012";
const R = "eu-west-2";
const old = new Date(Date.now() - 40 * 86400_000);
const recent = new Date();
const attr = { byResourceId: new Map(), currency: "USD", source: "fixture" as const };
const opp = (f: Parameters<typeof findingToCostOpportunity>[0]) => findingToCostOpportunity(f, attr, "USD")!;

const db = (o: Partial<DBInstance>): DBInstance => ({
  DBInstanceIdentifier: "db1",
  DBInstanceClass: "db.t4g.micro",
  Engine: "postgres",
  DBInstanceStatus: "available",
  AllocatedStorage: 20,
  StorageType: "gp2",
  MultiAZ: false,
  InstanceCreateTime: old,
  ...o,
});

describe("helpers", () => {
  it("non-prod needs an explicit env tag", () => {
    assert.equal(isNonProd({ Environment: "Dev" }), true);
    assert.equal(isNonProd({ env: "staging" }), true);
    assert.equal(isNonProd({ Environment: "prod" }), false);
    assert.equal(isNonProd({ Name: "dev-box" }), false);
    assert.equal(isNonProd(undefined), false);
  });
  it("previous-generation families", () => {
    assert.equal(previousGenFamily("db.m4.large"), "m4");
    assert.equal(previousGenFamily("t2.micro"), "t2");
    assert.equal(previousGenFamily("db.t4g.micro"), undefined);
    assert.equal(previousGenFamily("m7g.large"), undefined);
  });
});

describe("RDS checks", () => {
  it("stopped instance: storage cost from the verified eu-west-2 gp2 price", () => {
    const [f] = findingsForStoppedInstances([db({ DBInstanceStatus: "stopped" }), db({ DBInstanceIdentifier: "up" })], R, ACCT);
    assert.equal(f!.checkId, "rds.stopped-instances");
    assert.match(f!.evidence.toString() + JSON.stringify(f!.evidence), /auto/);
    const o = opp(f!);
    assert.equal(o.economics.estimatedMonthlySaving, 2.66); // 20 GiB × $0.133
    assert.equal(o.economics.savingUnknown, undefined);
  });
  it("stopped instance in an unpriced region: saving unknown, not guessed", () => {
    const [f] = findingsForStoppedInstances([db({ DBInstanceStatus: "stopped" })], "ap-south-1", ACCT);
    const o = opp(f!);
    assert.equal(o.economics.savingUnknown, true);
    assert.equal(o.economics.estimatedMonthlySaving, 0);
  });
  it("Multi-AZ storage uses the Multi-AZ rate", () => {
    assert.equal(rdsStorageMonthly(db({ MultiAZ: true }), "us-east-1"), 4.6);
  });
  it("idle needs datapoints, zero max connections, and age past the lookback", () => {
    const start = new Date(Date.now() - 14 * 86400_000);
    const m = new Map([
      ["db1", { max: 0, count: 14 }],
      ["busy", { max: 3, count: 14 }],
      ["nodata", { count: 0 }],
    ]);
    const dbs = [db({}), db({ DBInstanceIdentifier: "busy" }), db({ DBInstanceIdentifier: "nodata" }), db({ DBInstanceIdentifier: "new", InstanceCreateTime: recent })];
    m.set("new", { max: 0, count: 1 });
    const out = findingsForIdleInstances(dbs, m, R, ACCT, start);
    assert.deepEqual(out.map((f) => f.id), ["rds-idle-db1"]);
    assert.equal(opp(out[0]!).economics.savingUnknown, true);
  });
  it("old manual snapshots only past 90 days", () => {
    const snaps: DBSnapshot[] = [
      { DBSnapshotIdentifier: "old", SnapshotType: "manual", SnapshotCreateTime: new Date(Date.now() - 100 * 86400_000), AllocatedStorage: 20 },
      { DBSnapshotIdentifier: "new", SnapshotType: "manual", SnapshotCreateTime: recent, AllocatedStorage: 20 },
      { DBSnapshotIdentifier: "auto", SnapshotType: "automated", SnapshotCreateTime: new Date(Date.now() - 100 * 86400_000) },
    ];
    const out = findingsForOldManualSnapshots(snaps, R, ACCT);
    assert.deepEqual(out.map((f) => f.id), ["rds-oldsnap-old"]);
    assert.match(JSON.stringify(out[0]!.evidence), /Upper bound/);
  });
  it("previous-gen class, gp2 and Multi-AZ non-prod", () => {
    assert.equal(findingsForPreviousGenClasses([db({ DBInstanceClass: "db.m4.large" }), db({})], R, ACCT).length, 1);
    const gp2 = findingsForGp2Storage([db({}), db({ DBInstanceIdentifier: "g3", StorageType: "gp3" }), db({ DBInstanceIdentifier: "au", Engine: "aurora-mysql" })], R, ACCT);
    assert.deepEqual(gp2.map((f) => f.id), ["rds-gp2-db1"]);
    assert.equal(opp(gp2[0]!).economics.estimatedMonthlySaving, 0); // same list price in eu-west-2
    const maz = findingsForMultiAzNonProd(
      [db({ MultiAZ: true, TagList: [{ Key: "Environment", Value: "dev" }] }), db({ DBInstanceIdentifier: "prod", MultiAZ: true, TagList: [{ Key: "Environment", Value: "prod" }] })],
      R,
      ACCT
    );
    assert.deepEqual(maz.map((f) => f.id), ["rds-maz-nonprod-db1"]);
    assert.deepEqual(maz[0]!.tags, { Environment: "dev" });
  });
});

const svc = (o: Partial<Service>): Service => ({
  serviceName: "web",
  serviceArn: "arn:aws:ecs:eu-west-2:123456789012:service/c1/web",
  clusterArn: "arn:aws:ecs:eu-west-2:123456789012:cluster/c1",
  status: "ACTIVE",
  desiredCount: 1,
  launchType: "FARGATE",
  createdAt: old,
  ...o,
});

describe("ECS checks", () => {
  it("desiredCount 0 with target groups", () => {
    const out = findingsForZeroDesiredWithLb(
      [svc({ desiredCount: 0, loadBalancers: [{ targetGroupArn: "tg" }] }), svc({ serviceName: "nolb", desiredCount: 0 }), svc({ serviceName: "busy", loadBalancers: [{ targetGroupArn: "tg" }] })],
      R,
      ACCT
    );
    assert.deepEqual(out.map((f) => f.id), ["ecs-zero-lb-c1-web"]);
    assert.equal(opp(out[0]!).economics.savingUnknown, true);
  });
  it("Fargate Spot only for on-demand Fargate tagged non-prod", () => {
    const out = findingsForFargateSpot(
      [
        svc({ tags: [{ key: "env", value: "dev" }] }),
        svc({ serviceName: "prod", tags: [{ key: "env", value: "prod" }] }),
        svc({ serviceName: "spot", launchType: undefined, capacityProviderStrategy: [{ capacityProvider: "FARGATE_SPOT" }], tags: [{ key: "env", value: "dev" }] }),
        svc({ serviceName: "ec2", launchType: "EC2", tags: [{ key: "env", value: "dev" }] }),
      ],
      R,
      ACCT
    );
    assert.deepEqual(out.map((f) => f.id), ["ecs-spot-c1-web"]);
  });
  it("empty clusters need EC2 container instances and nothing running", () => {
    const c = (o: Partial<EcsCluster>): EcsCluster => ({ clusterName: "c1", status: "ACTIVE", registeredContainerInstancesCount: 2, runningTasksCount: 0, pendingTasksCount: 0, activeServicesCount: 0, ...o });
    const out = ecsEmpty([c({}), c({ clusterName: "fargate-only", registeredContainerInstancesCount: 0 }), c({ clusterName: "busy", runningTasksCount: 1 })], R, ACCT);
    assert.deepEqual(out.map((f) => f.id), ["ecs-empty-c1"]);
  });
  it("overprovisioned: low CPU and memory peaks with datapoints", () => {
    const start = new Date(Date.now() - 14 * 86400_000);
    const a = svc({});
    const b = svc({ serviceName: "hot", serviceArn: "arn:hot" });
    const util = new Map([
      [`${a.serviceArn}:cpu`, { max: 4, count: 14 }],
      [`${a.serviceArn}:mem`, { max: 12, count: 14 }],
      ["arn:hot:cpu", { max: 60, count: 14 }],
      ["arn:hot:mem", { max: 12, count: 14 }],
    ]);
    assert.deepEqual(findingsForOverprovisioned([a, b], util, R, ACCT, start).map((f) => f.id), ["ecs-lowutil-c1-web"]);
  });
});

describe("EKS checks", () => {
  const cl = (o: Partial<EksCluster>): EksCluster => ({ name: "k1", arn: "arn:aws:eks:eu-west-2:123456789012:cluster/k1", status: "ACTIVE", version: "1.33", ...o });
  const ng = (o: Partial<Nodegroup>): Nodegroup => ({ nodegroupName: "ng1", clusterName: "k1", status: "ACTIVE", scalingConfig: { desiredSize: 2 }, instanceTypes: ["t3.medium"], createdAt: old, resources: { autoScalingGroups: [{ name: "asg1" }] }, ...o });

  it("empty cluster: $73/month control plane from the verified price", () => {
    const out = eksEmpty(
      [
        { cluster: cl({}), nodegroups: [], fargateProfiles: 0, taggedInstances: 0 },
        { cluster: cl({ name: "scaled0" }), nodegroups: [ng({ scalingConfig: { desiredSize: 0 } })], fargateProfiles: 0, taggedInstances: 0 },
        { cluster: cl({ name: "busy" }), nodegroups: [ng({})], fargateProfiles: 0, taggedInstances: 0 },
        { cluster: cl({ name: "fargate" }), nodegroups: [], fargateProfiles: 1, taggedInstances: 0 },
        { cluster: cl({ name: "selfmanaged" }), nodegroups: [], fargateProfiles: 0, taggedInstances: 3 },
        { cluster: cl({ name: "auto", computeConfig: { enabled: true } }), nodegroups: [], fargateProfiles: 0, taggedInstances: 0 },
      ],
      R,
      ACCT
    );
    assert.deepEqual(out.map((f) => f.id), ["eks-empty-k1", "eks-empty-scaled0"]);
    assert.equal(opp(out[0]!).economics.estimatedMonthlySaving, 73);
  });
  it("extended support: $365/month surcharge", () => {
    const out = findingsForExtendedSupport([cl({ version: "1.29" }), cl({ name: "std" })], new Map([["1.29", "EXTENDED_SUPPORT"], ["1.33", "STANDARD_SUPPORT"]]), R, ACCT);
    assert.deepEqual(out.map((f) => f.id), ["eks-extended-k1"]);
    assert.equal(opp(out[0]!).economics.estimatedMonthlySaving, 365);
  });
  it("idle and previous-gen node groups", () => {
    const start = new Date(Date.now() - 14 * 86400_000);
    const cpu = new Map([["asg1", { max: 2, count: 14 }], ["asg2", { max: 40, count: 14 }]]);
    const idle = findingsForIdleNodegroups([ng({}), ng({ nodegroupName: "busy", resources: { autoScalingGroups: [{ name: "asg2" }] } })], cpu, R, ACCT, start);
    assert.deepEqual(idle.map((f) => f.id), ["eks-ng-idle-k1-ng1"]);
    assert.deepEqual(findingsForPrevGenNodegroups([ng({ instanceTypes: ["m4.large"] }), ng({ nodegroupName: "new" })], R, ACCT).map((f) => f.id), ["eks-ng-prevgen-k1-ng1"]);
  });
});

describe("registry and safety", () => {
  it("all new checks return fixtures (no AWS calls) in fixture mode", async () => {
    for (const c of [...RDS_CHECKS, ...ECS_CHECKS, ...EKS_CHECKS]) {
      const out = await c.run({ region: R, useFixtures: true });
      assert.ok(Array.isArray(out), c.id);
    }
  });
  it("getMetricAggregates keeps max / mean / count", async () => {
    const cw = { send: async () => ({ MetricDataResults: [{ Id: "q0", Values: [1, 5, 3] }, { Id: "q1", Values: [] }] }) } as never;
    const agg = await getMetricAggregates(cw, [
      { key: "a", namespace: "n", metricName: "m", dimensions: [], period: 86400, stat: "Maximum" },
      { key: "b", namespace: "n", metricName: "m", dimensions: [], period: 86400 },
    ], new Date(0), new Date());
    assert.deepEqual(agg.get("a"), { sum: 9, max: 5, mean: 3, count: 3 });
    assert.deepEqual(agg.get("b"), { sum: 0, count: 0 });
  });
  it("access-denied errors are classified for permission findings", () => {
    const e = Object.assign(new Error("User is not authorized to perform: eks:ListClusters"), { name: "AccessDeniedException" });
    assert.equal(isAccessDenied(e), true);
  });
});

describe("list-price currency labelling", () => {
  it("labels live list-price estimates USD even when the display currency is GBP", async () => {
    const { enrichCostOpportunities } = await import("../../enrich-opportunities");
    const base = {
      accountId: "123456789012", region: "eu-west-2", pillar: "cost", severity: "medium", status: "open",
      fixGuidance: "x", evidence: { summary: "x" },
    } as const;
    const hinted = { ...base, id: "a", checkId: "eks.empty-clusters", title: "t", resourceArn: "arn:aws:eks:eu-west-2:123456789012:cluster/c",
      costHint: { monthlyCost: 73, savingPercent: 100, category: "idle", confidence: 0.9, risk: "low", effort: "hours", lookbackDays: 0, basis: "b" } };
    const legacy = { ...base, id: "b", checkId: "ec2.unassociated-elastic-ips", title: "t", resourceArn: "arn:aws:ec2:eu-west-2:123456789012:elastic-ip/eipalloc-zz" };
    const live = { byResourceId: new Map(), currency: "GBP", source: "cost-explorer" as const, unit: "USD" };
    const opps = enrichCostOpportunities([hinted, legacy] as never, live, "GBP");
    assert.deepEqual(opps.map((o) => o.economics.currency), ["USD", "USD"]);
    const demo = { byResourceId: new Map(), currency: "GBP", source: "fixture" as const };
    assert.equal(enrichCostOpportunities([hinted] as never, demo, "GBP")[0].economics.currency, "GBP");
  });
});
