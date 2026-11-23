import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Instance, Volume } from "@aws-sdk/client-ec2";
import {
  findingsForIdleInstances,
  findingsForOversizedInstances,
  findingsForPreviousGenInstances,
  findingsForStoppedInstances,
  idleLookback,
  type InstanceMetrics,
} from "../ec2";
import { oneSizeDown } from "@/lib/billing/ec2-prices";

const R = "eu-west-2";
const A = "123456789012";
const inst = (id: string, type: string, state: string, extra: Partial<Instance> = {}): Instance =>
  ({ InstanceId: id, InstanceType: type, State: { Name: state }, PlatformDetails: "Linux/UNIX", LaunchTime: new Date("2026-01-01"), ...extra }) as Instance;
const agg = (mean: number, max: number, count: number, sum = mean * count) => ({ sum, max, mean, count });

describe("idleLookback", () => {
  it("defaults to 14 days, daily period", () => {
    assert.deepEqual(idleLookback({}), { hours: 336, short: false, period: 86400 });
  });
  it("short mode from SIGHTLINE_EC2_IDLE_LOOKBACK_HOURS", () => {
    assert.deepEqual(idleLookback({ SIGHTLINE_EC2_IDLE_LOOKBACK_HOURS: "1" }), { hours: 1, short: true, period: 300 });
    assert.equal(idleLookback({ SIGHTLINE_EC2_IDLE_LOOKBACK_HOURS: "0" }).short, false);
    assert.equal(idleLookback({ SIGHTLINE_EC2_IDLE_LOOKBACK_HOURS: "999" }).short, false);
  });
});

describe("ec2.idle-instances", () => {
  const lb = { hours: 336, short: false, period: 86400 };
  it("flags low CPU + network with a verified price", () => {
    const m = new Map<string, InstanceMetrics>([["i-1", { cpu: agg(0.5, 0.5, 14), cpuMax: agg(3, 3, 14), netIn: agg(0, 0, 14, 1000), netOut: agg(0, 0, 14, 1000) }]]);
    const f = findingsForIdleInstances([inst("i-1", "t3.nano", "running")], m, R, A, lb);
    assert.equal(f.length, 1);
    assert.equal(f[0]!.costHint!.monthlyCost, 4.31); // 0.0059 × 730
    assert.equal(f[0]!.costHint!.confidence, 0.8);
  });
  it("short lookback is low confidence and low severity", () => {
    const short = { hours: 1, short: true, period: 300 };
    const m = new Map<string, InstanceMetrics>([["i-1", { cpu: agg(0.2, 0.2, 12), cpuMax: agg(1, 1, 12), netIn: agg(0, 0, 12, 0), netOut: agg(0, 0, 12, 0) }]]);
    const f = findingsForIdleInstances([inst("i-1", "t3.nano", "running")], m, R, A, short);
    assert.equal(f[0]!.costHint!.confidence, 0.3);
    assert.equal(f[0]!.severity, "low");
    assert.match(f[0]!.title, /short lookback/);
  });
  it("busy CPU, busy network, missing data or sparse data are not idle", () => {
    const busy = new Map<string, InstanceMetrics>([["i-1", { cpu: agg(30, 30, 14), cpuMax: agg(80, 80, 14) }]]);
    assert.equal(findingsForIdleInstances([inst("i-1", "t3.nano", "running")], busy, R, A, lb).length, 0);
    const net = new Map<string, InstanceMetrics>([["i-1", { cpu: agg(0.5, 0.5, 14), cpuMax: agg(3, 3, 14), netIn: agg(0, 0, 14, 5e9) }]]);
    assert.equal(findingsForIdleInstances([inst("i-1", "t3.nano", "running")], net, R, A, lb).length, 0);
    assert.equal(findingsForIdleInstances([inst("i-1", "t3.nano", "running")], new Map(), R, A, lb).length, 0);
    const sparse = new Map<string, InstanceMetrics>([["i-1", { cpu: agg(0.5, 0.5, 3), cpuMax: agg(3, 3, 3) }]]);
    assert.equal(findingsForIdleInstances([inst("i-1", "t3.nano", "running")], sparse, R, A, lb).length, 0);
  });
  it("unknown saving for unpriced types or Windows", () => {
    const m = new Map<string, InstanceMetrics>([["i-1", { cpu: agg(0.5, 0.5, 14), cpuMax: agg(3, 3, 14) }]]);
    assert.equal(findingsForIdleInstances([inst("i-1", "x2iedn.large", "running")], m, R, A, lb)[0]!.costHint!.monthlyCost, null);
    assert.equal(findingsForIdleInstances([inst("i-1", "t3.nano", "running", { PlatformDetails: "Windows" })], m, R, A, lb)[0]!.costHint!.monthlyCost, null);
    assert.equal(findingsForIdleInstances([inst("i-1", "t3.nano", "running")], m, "ap-south-2", A, lb)[0]!.costHint!.monthlyCost, null);
  });
});

describe("ec2.stopped-instances-with-ebs", () => {
  it("prices attached gp3 + gp2 storage", () => {
    const i = inst("i-2", "t3.micro", "stopped", { BlockDeviceMappings: [{ Ebs: { VolumeId: "vol-a" } }, { Ebs: { VolumeId: "vol-b" } }] });
    const vols = [{ VolumeId: "vol-a", VolumeType: "gp3", Size: 8, Iops: 3000, Throughput: 125 }, { VolumeId: "vol-b", VolumeType: "gp2", Size: 10 }] as Volume[];
    const f = findingsForStoppedInstances([i], vols, R, A);
    assert.equal(f.length, 1);
    assert.equal(f[0]!.costHint!.monthlyCost, 1.9); // 8×0.0928 + 10×0.116 = 1.9024
  });
  it("unknown with provisioned gp3 IOPS; skipped with no volumes or when running", () => {
    const i = inst("i-2", "t3.micro", "stopped", { BlockDeviceMappings: [{ Ebs: { VolumeId: "vol-a" } }] });
    const f = findingsForStoppedInstances([i], [{ VolumeId: "vol-a", VolumeType: "gp3", Size: 8, Iops: 6000 }] as Volume[], R, A);
    assert.equal(f[0]!.costHint!.monthlyCost, null);
    assert.equal(findingsForStoppedInstances([inst("i-3", "t3.micro", "stopped")], [], R, A).length, 0);
    assert.equal(findingsForStoppedInstances([{ ...i, State: { Name: "running" } } as Instance], [], R, A).length, 0);
  });
});

describe("ec2.previous-generation-instances", () => {
  it("prices the gap to the current-gen equivalent", () => {
    const f = findingsForPreviousGenInstances([inst("i-4", "m4.large", "running"), inst("i-5", "m5.large", "running")], R, A);
    assert.equal(f.length, 1);
    assert.equal(f[0]!.costHint!.monthlyCost, 84.68); // 0.116 × 730
    assert.equal(f[0]!.costHint!.savingPercent, 4.31); // (0.116-0.111)/0.116
  });
  it("stopped → unknown saving", () => {
    assert.equal(findingsForPreviousGenInstances([inst("i-4", "t2.micro", "stopped")], R, A)[0]!.costHint!.monthlyCost, null);
  });
});

describe("ec2.oversized-instances", () => {
  it("one size down at medium risk with verified saving", () => {
    const m = new Map<string, InstanceMetrics>([["i-6", { cpu: agg(5, 5, 14), cpuMax: agg(25, 25, 14) }]]);
    const f = findingsForOversizedInstances([inst("i-6", "m5.xlarge", "running")], m, R, A);
    assert.equal(f.length, 1);
    assert.equal(f[0]!.costHint!.risk, "medium");
    assert.equal(f[0]!.costHint!.monthlyCost, 162.06);
    assert.equal(f[0]!.costHint!.savingPercent, 50);
  });
  it("skips idle (no double count), busy, smallest size", () => {
    const idle = new Map<string, InstanceMetrics>([["i-6", { cpu: agg(0.5, 0.5, 14), cpuMax: agg(2, 2, 14) }]]);
    assert.equal(findingsForOversizedInstances([inst("i-6", "m5.xlarge", "running")], idle, R, A).length, 0);
    const busy = new Map<string, InstanceMetrics>([["i-6", { cpu: agg(20, 20, 14), cpuMax: agg(90, 90, 14) }]]);
    assert.equal(findingsForOversizedInstances([inst("i-6", "m5.xlarge", "running")], busy, R, A).length, 0);
    assert.equal(oneSizeDown("t3.nano"), undefined);
    assert.equal(oneSizeDown("m5.2xlarge"), "m5.xlarge");
  });
});
