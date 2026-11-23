import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Volume } from "@aws-sdk/client-ec2";
import { EBS_GP2_CHECK_ID, ebsGp2VolumesCheck, findingsForGp2Volumes, gp2ToGp3Monthly, gp3PlanFor } from "../ebs-gp2";
import { findingsForNeverExpireLogGroups, LOG_RETENTION_CHECK_ID, logRetentionCheck, logRetentionEstimate, setLogsApiForTests } from "../log-retention";
import { CHECKS } from "../index";
import { findingToCostOpportunity } from "../../enrich-opportunities";
import { isAccessDenied } from "../../aws-client";
import { logsApi, LogsApiError, type LogsApi } from "../../logs-api";
import { roleActions } from "@/lib/setup/role-template";

const attribution = { byResourceId: new Map(), currency: "USD", source: "cost-explorer" as const };
const toOpp = (f: Parameters<typeof findingToCostOpportunity>[0]) => findingToCostOpportunity(f, attribution, "USD")!;
const GIB = 1024 ** 3;
const DAY = 86_400_000;
const NOW = new Date("2026-10-29T12:00:00Z");
const vol = (o: Partial<Volume>): Volume => ({ VolumeId: "vol-0abc", VolumeType: "gp2", Size: 3000, State: "in-use", CreateTime: new Date("2026-01-01T00:00:00Z"), Attachments: [{ InstanceId: "i-1" }], ...o });

afterEach(() => setLogsApiForTests(undefined));

describe("ec2.gp2-volumes", () => {
  it("keeps gp2's IOPS and throughput baseline on gp3", () => {
    assert.deepEqual(gp3PlanFor(100), { gp2Iops: 300, gp2ThroughputMiBps: 128, gp3Iops: 3000, gp3ThroughputMiBps: 125, extraIops: 0, extraThroughputMiBps: 0 });
    assert.equal(gp3PlanFor(2000).gp3Iops, 6000);
    assert.equal(gp3PlanFor(2000).gp3ThroughputMiBps, 250);
    assert.equal(gp3PlanFor(20_000).gp3Iops, 16_000, "gp2 caps at 16,000 IOPS");
    assert.equal(gp3PlanFor(10).gp2Iops, 100, "gp2 minimum 100 IOPS");
  });

  it("prices gp2 vs gp3 with extra IOPS and throughput from verified list prices", () => {
    // us-east-1: gp2 3000 × 0.10 = 300; gp3 3000 × 0.08 + 6000 × 0.005 + 125 × 0.04 = 275
    assert.deepEqual(gp2ToGp3Monthly("us-east-1", 3000), { gp2: 300, gp3: 275, plan: gp3PlanFor(3000) });
    // eu-west-2: gp2 500 × 0.116 = 58; gp3 500 × 0.0928 + 125 × 0.0464 = 52.2
    assert.equal(gp2ToGp3Monthly("eu-west-2", 500)!.gp3, 52.2);
    assert.equal(gp2ToGp3Monthly("ap-south-1", 500), null);
  });

  it("flags attached gp2 volumes only where gp3 is cheaper, as CostOpportunities", () => {
    const fs = findingsForGp2Volumes(
      [vol({}), vol({ VolumeId: "vol-gp3", VolumeType: "gp3" }), vol({ VolumeId: "vol-free", State: "available" }), vol({ VolumeId: "vol-171", Size: 171 })],
      "us-east-1",
      "111111111111"
    );
    assert.deepEqual(fs.map((f) => f.id), ["ebs-gp2-vol-0abc"], "gp3, unattached and not-cheaper (171 GiB needs paid throughput) are skipped");
    const o = toOpp(fs[0]!);
    assert.equal(o.resource.id, "vol-0abc");
    assert.equal(o.resource.type, "AWS::EC2::Volume");
    assert.equal(o.checkId, EBS_GP2_CHECK_ID);
    assert.equal(o.economics.currentMonthlyCost, 300);
    assert.equal(o.economics.estimatedMonthlySaving, 25);
    assert.equal(o.analysis.confidence, 0.85);
    const raw = (o.evidence[0] as { raw: Record<string, unknown> }).raw;
    assert.equal(raw.suggestedIops, 9000);
    assert.equal(raw.CreateTime, "2026-01-01T00:00:00.000Z");
  });

  it("reports the saving as unknown where prices aren't verified", () => {
    const o = toOpp(findingsForGp2Volumes([vol({})], "ap-south-1", "111111111111")[0]!);
    assert.equal(o.economics.savingUnknown, true);
  });

  it("is registered, and uses fixtures in demo mode without calling AWS", async () => {
    assert.ok(CHECKS.includes(ebsGp2VolumesCheck));
    const fs = await ebsGp2VolumesCheck.run({ region: "us-east-1", useFixtures: true });
    assert.deepEqual(fs.map((f) => f.id), ["ebs-gp2-vol-0fixturegp2big01", "ebs-gp2-vol-0fixturegp2sm001"]);
  });
});

describe("logs.never-expire-log-groups", () => {
  it("estimates the share older than 30 days and scores confidence", () => {
    const e = logRetentionEstimate(100 * GIB, 400, "us-east-1");
    assert.equal(e.current, 3);
    assert.equal(e.share, 1 - 30 / 400);
    assert.equal(e.confidence, 0.75);
    assert.equal(logRetentionEstimate(100 * GIB, 90, "us-east-1").confidence, 0.55, "young groups: lower confidence");
    assert.equal(logRetentionEstimate(0.5 * GIB, 400, "us-east-1").confidence, 0.55, "tiny groups: lower confidence");
    assert.equal(logRetentionEstimate(GIB, 400, "eu-west-2").price, 0.0315);
    assert.equal(logRetentionEstimate(GIB, 400, "ap-south-1").current, null);
  });

  it("flags only never-expire groups with data older than the retention", () => {
    const groups = [
      { logGroupName: "/a/old", storedBytes: 200 * GIB, creationTime: NOW.getTime() - 400 * DAY },
      { logGroupName: "/a/kept", storedBytes: 200 * GIB, creationTime: NOW.getTime() - 400 * DAY, retentionInDays: 14 },
      { logGroupName: "/a/young", storedBytes: 200 * GIB, creationTime: NOW.getTime() - 20 * DAY },
      { logGroupName: "/a/empty", storedBytes: 0, creationTime: NOW.getTime() - 400 * DAY },
    ];
    const fs = findingsForNeverExpireLogGroups(groups, "us-east-1", "111111111111", new Map([["/a/old", { team: "x" }]]), NOW);
    assert.deepEqual(fs.map((f) => f.id), ["logs-never-a-old"]);
    const o = toOpp(fs[0]!);
    assert.equal(o.resource.id, "/a/old", "log group names keep their slashes");
    assert.equal(o.resource.type, "AWS::Logs::LogGroup");
    assert.equal(o.checkId, LOG_RETENTION_CHECK_ID);
    assert.equal(o.economics.currentMonthlyCost, 6);
    assert.equal(o.economics.estimatedMonthlySaving, 5.55);
    assert.equal(o.analysis.risk, "medium");
    assert.deepEqual(o.resource.tags, { team: "x" });
  });

  it("pages DescribeLogGroups, reads tags, and keeps going without tag permission", async () => {
    const calls: string[] = [];
    const fake = (tagsDenied: boolean): LogsApi => ({
      async describeLogGroups(token) {
        calls.push(`describe:${token ?? ""}`);
        return token
          ? { logGroups: [{ logGroupName: "/p/two", storedBytes: 10 * GIB, creationTime: Date.now() - 300 * DAY }] }
          : { logGroups: [{ logGroupName: "/p/one", storedBytes: 10 * GIB, creationTime: Date.now() - 300 * DAY }], nextToken: "t2" };
      },
      async listTags(arn) {
        calls.push(`tags:${arn}`);
        if (tagsDenied) throw new LogsApiError("AccessDeniedException", "not authorized", 400);
        return { Environment: "dev" };
      },
    });
    setLogsApiForTests(() => fake(false));
    const fs = await logRetentionCheck.run({ region: "us-east-1", accountId: "111111111111" });
    assert.equal(fs.length, 2);
    assert.deepEqual(fs[0]!.tags, { Environment: "dev" });
    assert.ok(calls.includes("describe:t2"));
    setLogsApiForTests(() => fake(true));
    const fs2 = await logRetentionCheck.run({ region: "us-east-1", accountId: "111111111111" });
    assert.equal(fs2.length, 2);
    assert.deepEqual(fs2[0]!.tags, {});
  });

  it("turns AccessDenied on DescribeLogGroups into a permission finding", async () => {
    setLogsApiForTests(() => ({
      describeLogGroups: async () => {
        throw new LogsApiError("AccessDeniedException", "User is not authorized to perform: logs:DescribeLogGroups", 400);
      },
      listTags: async () => ({}),
    }));
    const fs = await logRetentionCheck.run({ region: "us-east-1", accountId: "111111111111" });
    assert.equal(fs.length, 1);
    assert.match(JSON.stringify(fs[0]), /logs:DescribeLogGroups/);
  });

  it("the Logs client signs read-only calls and maps errors", async () => {
    const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fetcher = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
      seen.push({ url, headers: init.headers, body: init.body });
      if (seen.length === 1) return new Response(JSON.stringify({ logGroups: [{ logGroupName: "/x" }] }), { status: 200 });
      return new Response(JSON.stringify({ __type: "com.amazonaws#AccessDeniedException", message: "no" }), { status: 400 });
    }) as unknown as typeof fetch;
    const api = logsApi("eu-west-2", { accessKeyId: "AKIDEXAMPLENOTREAL", secretAccessKey: "not-a-real-secret" }, fetcher);
    assert.deepEqual((await api.describeLogGroups()).logGroups, [{ logGroupName: "/x" }]);
    assert.equal(seen[0]!.url, "https://logs.eu-west-2.amazonaws.com/");
    assert.equal(seen[0]!.headers["x-amz-target"], "Logs_20140328.DescribeLogGroups");
    assert.match(seen[0]!.headers["authorization"]!, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLENOTREAL\/\d{8}\/eu-west-2\/logs\/aws4_request/);
    const err = await api.listTags("arn:aws:logs:eu-west-2:1:log-group:/x").catch((e) => e);
    assert.ok(isAccessDenied(err));
    assert.throws(() => logsApi("eu-west-2; rm", undefined, fetcher));
  });

  it("uses fixtures in demo mode", async () => {
    assert.ok(CHECKS.includes(logRetentionCheck));
    const fs = await logRetentionCheck.run({ region: "us-east-1", useFixtures: true });
    assert.deepEqual(fs.map((f) => f.id).sort(), ["logs-never-acme-prod-audit", "logs-never-aws-ecs-new-service", "logs-never-aws-lambda-orders-api"]);
  });
});

describe("least-privilege IAM docs", () => {
  it("every role template and deploy policy lists the new read-only actions", () => {
    const actions = roleActions(false);
    assert.ok(actions.includes("ec2:DescribeVolumes") && actions.includes("logs:DescribeLogGroups") && actions.includes("logs:ListTagsForResource"));
    assert.ok(!actions.some((a) => /^logs:(Put|Delete|Create|Associate|Tag|Untag)/.test(a)), "no Logs write action");
    for (const f of ["docs/saas-customer-permissions.json", "deploy/customer-role/sightline-read-only-role.yaml", "deploy/in-account/terraform/main.tf", "deploy/in-account/terraform/member-role/main.tf", "deploy/in-account/cloudformation/sightline-scanner.yaml", "deploy/in-account/cloudformation/sightline-member-role.yaml"]) {
      const s = readFileSync(path.join(process.cwd(), f), "utf8");
      assert.match(s, /logs:DescribeLogGroups/, f);
      assert.match(s, /logs:ListTagsForResource/, f);
    }
  });
});
