/**
 * End-to-end tests against Floci, a local AWS emulator (http://localhost:4566).
 * Run with `npm run test:floci` (see docs/testing/floci.md): that script starts
 * or reuses Floci, seeds idle/waste resources with scripts/floci/seed.sh and
 * then runs this file. $0 and no real AWS: dummy credentials, a loopback-only
 * endpoint override (SIGHTLINE_AWS_ENDPOINT) and a dead HTTPS proxy for every
 * child process. Skipped unless SIGHTLINE_FLOCI=1.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { CloudWatchClient } from "@aws-sdk/client-cloudwatch";
import { DescribeInstancesCommand, DescribeNatGatewaysCommand, EC2Client, TerminateInstancesCommand } from "@aws-sdk/client-ec2";
import { KMSClient, GetKeyRotationStatusCommand, RotateKeyOnDemandCommand } from "@aws-sdk/client-kms";
import { DescribeDBInstancesCommand, RDSClient } from "@aws-sdk/client-rds";
import { awsConfig, localAwsEndpoint } from "@/lib/aws/endpoint";
import { assumeCustomerRole } from "@/lib/connect/assume-role";
import { describeOrganization, listActiveAccounts, organizationsClient } from "@/lib/connect/organizations";
import { discoverEnabledRegions } from "@/lib/scan-engine/regions";
import { runScan } from "@/lib/scan-engine/runner";
import { getMetricAggregates } from "@/lib/scan-engine/cloudwatch-batch";
import { findingsForIdleInstances as ec2Idle, type InstanceMetrics } from "@/lib/scan-engine/checks/ec2";
import { findingsForIdleInstances as rdsIdle } from "@/lib/scan-engine/checks/rds";
import { findingsForIdleNatGateways, IDLE_NAT_CHECK_ID, sumNatTrafficBytesBatch } from "@/lib/scan-engine/checks/idle-nat-gateways";
import { findingsForNeverExpireLogGroups } from "@/lib/scan-engine/checks/log-retention";
import { logsApi } from "@/lib/scan-engine/logs-api";
import { openSecret, sealSecret } from "@/lib/security/secret-box";
import { fetchBillingAttribution } from "@/lib/billing/cost-explorer";
import { queryCostExplorer } from "@/lib/cost-data/cost-explorer-source";
import { fetchAwsBudgets } from "@/lib/budgets/aws-budgets";
import { queryCosts } from "@/lib/cost-data/explorer";
import { FilePlatformStore } from "@/lib/platform/store";
import { runAthenaQuery, AthenaQueryError } from "@/lib/cost-data/athena";
import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { CostExplorerClient } from "@aws-sdk/client-cost-explorer";
import { BedrockClient } from "@aws-sdk/client-bedrock";
import { defaultS3Client, enrichFromInvocationLogs, readDestination, type InvocationLogClients } from "@/lib/ai-spend/sources/bedrock/invocation-logs/collect";
import { SliceAggregator } from "@/lib/ai-spend/sources/bedrock/invocation-logs/parse";
import { loadTopology } from "@/lib/network-flow/topology";
import { readInsightsFlows, readS3Flows, readAthenaFlows } from "@/lib/network-flow/sources";
import { buildNetworkFlowReport, networkFlowWindow } from "@/lib/network-flow/service";
import { fetchCeTransfer, toBillLines } from "@/lib/network-flow/bill";
import { parseCostQuery } from "@/lib/cost-data/validate";
import http from "node:http";
import { createApiKey } from "@/lib/public-api/keys";
import { setPlatformStoreForTests } from "@/lib/platform/store";
import { GET as validateFilterGet, POST as validateFilterPost } from "@/app/api/v1/filters/validate/route";

const ENABLED = process.env.SIGHTLINE_FLOCI === "1";
const EP = process.env.SIGHTLINE_AWS_ENDPOINT ?? "";
const ACCOUNT = "000000000000";
const ROLE = `arn:aws:iam::${ACCOUNT}:role/SightlineReadOnly`;
const EXTERNAL_ID = "floci-external-id-1234";
const REGIONS = ["us-east-1", "eu-west-2"];
const ROOT = path.resolve(__dirname, "../../..");

function seed(): Record<string, string> {
  const file = process.env.SIGHTLINE_FLOCI_SEED ?? "/tmp/sightline-floci-seed.env";
  return Object.fromEntries(
    readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])
  );
}

const ec2 = (r: string) => new EC2Client(awsConfig({ region: r }));
const cw = (r: string) => new CloudWatchClient(awsConfig({ region: r }));

describe("Floci end-to-end (local AWS emulator)", { skip: ENABLED ? false : "set SIGHTLINE_FLOCI=1 (npm run test:floci)" }, () => {
  let S: Record<string, string> = {};
  before(() => {
    // Hard guard: never run against anything but loopback, never with real credentials.
    assert.match(localAwsEndpoint() ?? "", /^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    assert.equal(process.env.AWS_ACCESS_KEY_ID, "test");
    assert.equal(process.env.AWS_PROFILE, undefined);
    S = seed();
  });

  describe("endpoint override safety", () => {
    it("is off by default and refuses non-loopback hosts", () => {
      assert.equal(localAwsEndpoint({}), undefined);
      assert.throws(() => localAwsEndpoint({ SIGHTLINE_AWS_ENDPOINT: "https://evil.example.com" }), /localhost/);
      assert.throws(() => localAwsEndpoint({ SIGHTLINE_AWS_ENDPOINT: "http://localhost.evil.com:4566" }), /localhost/);
      assert.throws(() => localAwsEndpoint({ SIGHTLINE_AWS_ENDPOINT: "http://localhost:4566", NODE_ENV: "production" }), /production/);
      assert.equal(localAwsEndpoint({ SIGHTLINE_AWS_ENDPOINT: "http://127.0.0.1:4566/" }), "http://127.0.0.1:4566");
    });
  });

  describe("STS AssumeRole with External ID", () => {
    it("assumes the customer role with the right External ID", async () => {
      const r = await assumeCustomerRole({ roleArn: ROLE, externalId: EXTERNAL_ID });
      assert.equal(r.accountId, ACCOUNT);
      assert.match(r.assumedRoleArn, /assumed-role\/SightlineReadOnly\//);
    });
    it("is refused with the wrong External ID (confused-deputy guard)", async () => {
      await assert.rejects(assumeCustomerRole({ roleArn: ROLE, externalId: "not-the-external-id" }), /AccessDenied|not authorized/);
    });
    it("the assumed role is least-privilege: a write is denied", async () => {
      const r = await assumeCustomerRole({ roleArn: ROLE, externalId: EXTERNAL_ID });
      const c = new EC2Client(awsConfig({ region: "us-east-1", credentials: r.credentials }));
      await assert.rejects(c.send(new TerminateInstancesCommand({ InstanceIds: [S.us_east_1_INSTANCE!] })), /not authorized|AccessDenied|UnauthorizedOperation/);
    });
  });

  describe("Organizations", () => {
    it("describes the org and lists ACTIVE member accounts", async () => {
      const org = await describeOrganization(organizationsClient());
      assert.match(org.organizationId ?? "", /^o-/);
      assert.equal(org.managementAccountId, ACCOUNT);
      const accounts = await listActiveAccounts(organizationsClient());
      assert.ok(accounts.some((a) => a.accountName === "floci-member"), JSON.stringify(accounts));
      assert.ok(accounts.some((a) => a.accountId === ACCOUNT));
    });
  });

  describe("multi-region scan through the assumed role", () => {
    let result: Awaited<ReturnType<typeof runScan>>;
    before(async () => {
      result = await runScan({ regions: REGIONS, roleArn: ROLE, externalId: EXTERNAL_ID });
    });
    it("discovers enabled regions with ec2:DescribeRegions", async () => {
      const regions = await discoverEnabledRegions("us-east-1");
      for (const r of REGIONS) assert.ok(regions.includes(r));
    });
    it("is a live scan of both regions with no failed checks", () => {
      assert.equal(result.scanRun.mode, "live");
      assert.equal(result.scanRun.credentialMode, "saas-assume-role");
      assert.deepEqual(result.scanRun.regionStatuses.map((s) => [s.region, s.status, s.checksFailed]), REGIONS.map((r) => [r, "succeeded", 0]));
      assert.equal(result.scanRun.global.checksFailed, 0);
    });
    it("finds the seeded waste in each region (unattached EBS, Elastic IP, gp2 EBS, RDS gp2)", () => {
      for (const r of REGIONS) {
        const p = r.replace(/-/g, "_");
        const has = (check: string, id: string) => result.findings.some((f) => f.checkId === check && f.region === r && (f.resourceArn ?? "").endsWith(id));
        assert.ok(has("ec2.unattached-ebs-volumes", S[`${p}_VOLUME`]!), `${r} unattached volume`);
        assert.ok(has("ec2.unassociated-elastic-ips", S[`${p}_EIP`]!), `${r} EIP`);
        assert.ok(has("ec2.gp2-volumes", S[`${p}_GP2`]!), `${r} gp2 volume`);
        assert.ok(has("rds.gp2-storage", "floci-idle-db"), `${r} RDS gp2`);
      }
    });
    it("flags only the bucket with public access not blocked", () => {
      const s3 = result.findings.filter((f) => f.checkId === "s3.public-access-block").map((f) => f.resourceArn);
      assert.deepEqual(s3, ["arn:aws:s3:::sightline-floci-public"]);
    });
    it("never flags resources younger than the 14-day lookback as idle", () => {
      for (const c of ["ec2.idle-instances", "ec2.idle-nat-gateways", "rds.idle-instances"]) assert.ok(!result.findings.some((f) => f.checkId === c), c);
    });
    it("turns waste into priced opportunities", () => {
      assert.ok(result.opportunities.length >= 8, String(result.opportunities.length));
      assert.ok(result.opportunities.every((o) => o.economics.estimatedMonthlySaving >= 0));
    });
  });

  describe("idle detection on Floci CloudWatch data", () => {
    it("EC2: near-zero CPU and network over the window is idle", async () => {
      const r = "us-east-1";
      const id = S.us_east_1_INSTANCE!;
      const out = await ec2(r).send(new DescribeInstancesCommand({ InstanceIds: [id] }));
      const inst = out.Reservations![0]!.Instances!;
      const end = new Date();
      const start = new Date(end.getTime() - 2 * 3_600_000);
      const dims = [{ Name: "InstanceId", Value: id }];
      const agg = await getMetricAggregates(cw(r), [
        { key: "cpu", namespace: "AWS/EC2", metricName: "CPUUtilization", dimensions: dims, period: 300, stat: "Average" },
        { key: "cpuMax", namespace: "AWS/EC2", metricName: "CPUUtilization", dimensions: dims, period: 300, stat: "Maximum" },
        { key: "netIn", namespace: "AWS/EC2", metricName: "NetworkIn", dimensions: dims, period: 300, stat: "Sum" },
        { key: "netOut", namespace: "AWS/EC2", metricName: "NetworkOut", dimensions: dims, period: 300, stat: "Sum" },
      ], start, end);
      assert.ok((agg.get("cpu")?.count ?? 0) >= 20, `datapoints: ${agg.get("cpu")?.count}`);
      const m = new Map<string, InstanceMetrics>([[id, { cpu: agg.get("cpu"), cpuMax: agg.get("cpuMax"), netIn: agg.get("netIn"), netOut: agg.get("netOut") }]]);
      const f = ec2Idle(inst, m, r, ACCOUNT, { hours: 2, short: true, period: 300 });
      assert.equal(f.length, 1);
      assert.equal(f[0]!.checkId, "ec2.idle-instances");
    });
    it("NAT gateway: zero bytes processed is idle", async () => {
      const r = "eu-west-2";
      const nats = (await ec2(r).send(new DescribeNatGatewaysCommand({ NatGatewayIds: [S.eu_west_2_NAT!] }))).NatGateways!;
      const end = new Date();
      const bytes = await sumNatTrafficBytesBatch(cw(r), [S.eu_west_2_NAT!], new Date(end.getTime() - 3 * 3_600_000), end);
      assert.equal(bytes.get(S.eu_west_2_NAT!), 0);
      const start = new Date(nats[0]!.CreateTime!.getTime() + 1000);
      const f = await findingsForIdleNatGateways(nats, { region: r, accountId: ACCOUNT, checkId: IDLE_NAT_CHECK_ID, cw: cw(r), start, end, lookbackDays: 14 });
      assert.equal(f.length, 1);
    });
    it("RDS: zero DatabaseConnections is idle", async () => {
      const r = "us-east-1";
      const dbs = (await new RDSClient(awsConfig({ region: r })).send(new DescribeDBInstancesCommand({ DBInstanceIdentifier: "floci-idle-db" }))).DBInstances!;
      const end = new Date();
      const agg = await getMetricAggregates(cw(r), [{ key: "c", namespace: "AWS/RDS", metricName: "DatabaseConnections", dimensions: [{ Name: "DBInstanceIdentifier", Value: "floci-idle-db" }], period: 300, stat: "Maximum" }], new Date(end.getTime() - 3 * 3_600_000), end);
      assert.ok((agg.get("c")?.count ?? 0) > 0);
      // Floci omits InstanceCreateTime; the check rightly never calls an instance of unknown age idle.
      assert.equal(rdsIdle(dbs, new Map([["floci-idle-db", { max: agg.get("c")!.max, count: agg.get("c")!.count }]]), r, ACCOUNT, new Date()).length, 0);
      const aged = dbs.map((d) => ({ ...d, InstanceCreateTime: d.InstanceCreateTime ?? new Date(Date.now() - 30 * 86_400_000) }));
      const f = rdsIdle(aged, new Map([["floci-idle-db", { max: agg.get("c")!.max, count: agg.get("c")!.count }]]), r, ACCOUNT, new Date(Date.now() - 14 * 86_400_000));
      assert.equal(f.length, 1);
    });
  });

  describe("CloudWatch Logs retention (hand-written signed client)", () => {
    it("lists log groups and flags only the never-expire group once it is old enough", async () => {
      const api = logsApi("eu-west-2");
      const { logGroups } = await api.describeLogGroups();
      const names = logGroups.map((g) => g.logGroupName);
      assert.ok(names.includes("/floci/never-expire") && names.includes("/floci/has-retention"));
      assert.equal(findingsForNeverExpireLogGroups(logGroups, "eu-west-2", ACCOUNT).length, 0, "too young to save anything yet");
      const later = new Date(Date.now() + 90 * 86_400_000);
      const f = findingsForNeverExpireLogGroups(logGroups, "eu-west-2", ACCOUNT, new Map(), later);
      assert.deepEqual(f.map((x) => x.resourceArn), [`arn:aws:logs:eu-west-2:${ACCOUNT}:log-group:/floci/never-expire`]);
      assert.deepEqual(await api.listTags(`arn:aws:logs:eu-west-2:${ACCOUNT}:log-group:/floci/never-expire`), {});
    });
  });

  describe("KMS encryption at rest", () => {
    const saved = { id: process.env.SIGHTLINE_KMS_KEY_ID, prev: process.env.SIGHTLINE_KMS_KEY_ID_PREVIOUS };
    after(() => {
      process.env.SIGHTLINE_KMS_KEY_ID = saved.id ?? "";
      process.env.SIGHTLINE_KMS_KEY_ID_PREVIOUS = saved.prev ?? "";
    });
    it("seals and opens a secret with a KMS data key", async () => {
      process.env.SIGHTLINE_KMS_KEY_ID = S.KMS_KEY!;
      const sealed = await sealSecret("floci-secret", "test:floci");
      assert.ok(sealed.startsWith("sl1:kms:"));
      assert.ok(!sealed.includes("floci-secret"));
      assert.deepEqual(await openSecret(sealed, "test:floci"), { value: "floci-secret", migrated: false });
      await assert.rejects(openSecret(sealed, "other-purpose"));
    });
    it("survives AWS key-material rotation", async () => {
      process.env.SIGHTLINE_KMS_KEY_ID = S.KMS_KEY!;
      const sealed = await sealSecret("before-rotation", "test:floci");
      const kms = new KMSClient(awsConfig({ region: "us-east-1" }));
      assert.equal((await kms.send(new GetKeyRotationStatusCommand({ KeyId: S.KMS_KEY! }))).KeyRotationEnabled, true);
      await kms.send(new RotateKeyOnDemandCommand({ KeyId: S.KMS_KEY! }));
      assert.equal((await openSecret(sealed, "test:floci")).value, "before-rotation");
    });
    it("moves to a new key: old values open via SIGHTLINE_KMS_KEY_ID_PREVIOUS and are marked for re-saving", async () => {
      process.env.SIGHTLINE_KMS_KEY_ID = S.KMS_KEY!;
      const old = await sealSecret("old-key-value", "test:floci");
      process.env.SIGHTLINE_KMS_KEY_ID = S.KMS_KEY_NEXT!;
      process.env.SIGHTLINE_KMS_KEY_ID_PREVIOUS = S.KMS_KEY!;
      assert.deepEqual(await openSecret(old, "test:floci"), { value: "old-key-value", migrated: true });
      const fresh = await sealSecret("new-key-value", "test:floci");
      assert.deepEqual(await openSecret(fresh, "test:floci"), { value: "new-key-value", migrated: false });
      process.env.SIGHTLINE_KMS_KEY_ID_PREVIOUS = "";
      await assert.rejects(openSecret(old, "test:floci"));
    });
  });

  describe("Filter language", () => {
    const end = new Date().toISOString().slice(0, 10);
    const start = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
    const fq = (filter: string, groupBy = "service") => parseCostQuery(new URLSearchParams({ start, end, groupBy, limit: "50", filter }));
    it("filters Floci Cost Explorer data by an expression (pushed down as And/Or/Not, LIKE in memory), deterministically", async () => {
      // Floci answers the real GetCostAndUsage call (and applies the Expression), but prices every line at $0,
      // which Sightline drops. The wrapper re-prices each returned line at $1 so the filtering is observable.
      const sent: Record<string, unknown>[] = [];
      const real = new CostExplorerClient(awsConfig({ region: "us-east-1" }));
      const ce = {
        async send(cmd: unknown) {
          sent.push((cmd as { input: Record<string, unknown> }).input);
          const out = (await real.send(cmd as never)) as { ResultsByTime?: { Groups?: { Metrics?: Record<string, { Amount?: string }> }[] }[] };
          for (const day of out.ResultsByTime ?? []) for (const g of day.Groups ?? []) for (const m of Object.values(g.Metrics ?? {})) m.Amount = "1";
          return out;
        },
      };
      const keys = (r: { groups: { group: string }[] }) => r.groups.map((g) => g.group).filter((k) => k && k !== "Other").sort();
      const base = await queryCosts(fq(""), { ce });
      assert.equal(base.source, "cost-explorer");
      const all = keys(base);
      assert.ok(all.length >= 3, `Floci Cost Explorer should return several services (got ${all.join(", ")})`);
      const [a, b] = all;
      const perService = base.total / all.length;
      const eq = await queryCosts(fq(`costs.service = '${a}'`), { ce });
      assert.deepEqual(keys(eq), [a]);
      assert.deepEqual(sent.at(-1)?.Filter, { Dimensions: { Key: "SERVICE", Values: [a], MatchOptions: ["EQUALS"] } }, "simple expression → classic filter");
      // NOT and OR take the where path: a Not / Or Expression is sent to (and applied by) Floci Cost Explorer.
      const not = await queryCosts(fq(`NOT costs.service = '${a}'`), { ce });
      assert.deepEqual(sent.at(-1)?.Filter, { Not: { Dimensions: { Key: "SERVICE", Values: [a], MatchOptions: ["EQUALS"] } } });
      assert.deepEqual(keys(not), all.filter((k) => k !== a));
      assert.equal(r6(eq.total + not.total), r6(base.total), "A and NOT A partition the bill");
      const or = await queryCosts(fq(`costs.service = '${a}' OR (costs.service IN ('${b}') AND NOT costs.region = 'nowhere-1')`), { ce });
      assert.ok(JSON.stringify(sent.at(-1)?.Filter).includes('"Or"'));
      assert.deepEqual(keys(or), [a, b].sort());
      assert.equal(r6(or.total), r6(2 * perService));
      // LIKE is not expressible in Cost Explorer: grouped by service, no Filter sent, matched in memory.
      const like = await queryCosts(fq("costs.service LIKE 'Amazon%' AND costs.service NOT LIKE '%S3'"), { ce });
      assert.equal(sent.at(-1)?.Filter, undefined);
      const want = all.filter((k) => k.startsWith("Amazon") && !k.endsWith("S3"));
      assert.deepEqual(keys(like), want);
      assert.ok(want.length > 0 && want.length < all.length);
      const again = await queryCosts(fq(`NOT costs.service = '${a}'`), { ce });
      assert.deepEqual(again, not, "same expression, same answer");
    });
  });

  describe("Filter language: Terraform plan-time validation (real terraform CLI, provider binary, Sightline validate route)", () => {
    let dir = "";
    let server: http.Server | undefined;
    let env: Record<string, string | undefined> = {};
    let providerBlock = "";
    before(async () => {
      dir = mkdtempSync(path.join(os.tmpdir(), "sightline-tf-filter-"));
      const bin = path.join(dir, "bin");
      const build = spawnSync("go", ["build", "-o", path.join(bin, "terraform-provider-sightline"), "."], { cwd: path.join(ROOT, "terraform-provider-sightline"), encoding: "utf8", env: { ...process.env, GOPROXY: "off", GOFLAGS: "-mod=mod" } });
      assert.equal(build.status, 0, `go build: ${build.stderr}`);
      setPlatformStoreForTests(new FilePlatformStore(null));
      const { key } = await createApiKey({ name: "terraform", scopes: ["reports:read"] }, "floci");
      // Only the validate route is served: plan must never create, read or change anything.
      server = http.createServer(async (rq, rs) => {
        const chunks: Buffer[] = [];
        for await (const c of rq) chunks.push(c as Buffer);
        const isValidate = (rq.url ?? "").startsWith("/api/v1/filters/validate");
        const request = new Request(`http://127.0.0.1${rq.url}`, { method: rq.method, headers: rq.headers as Record<string, string>, body: rq.method === "GET" ? undefined : Buffer.concat(chunks) });
        const res = !isValidate ? new Response("only the validate route is served", { status: 404 }) : rq.method === "POST" ? await validateFilterPost(request) : await validateFilterGet(request);
        rs.writeHead(res.status, { "content-type": res.headers.get("content-type") ?? "application/json" });
        rs.end(Buffer.from(await res.arrayBuffer()));
      });
      await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
      const port = (server.address() as { port: number }).port;
      const cfg = path.join(dir, "dev.tfrc");
      writeFileSync(cfg, `provider_installation {\n  dev_overrides {\n    "civilisedcoder/sightline" = "${bin}"\n  }\n  direct {}\n}\n`);
      env = { ...process.env, TF_CLI_CONFIG_FILE: cfg, TF_IN_AUTOMATION: "1", CHECKPOINT_DISABLE: "1" };
      // Throwaway key from the in-memory store above, valid only for this local server.
      providerBlock = `provider "sightline" {\n  host    = "http://127.0.0.1:${port}"\n  api_key = "${key}"\n}\n`;
    });
    after(() => {
      server?.close();
      setPlatformStoreForTests(undefined);
      if (dir) rmSync(dir, { recursive: true, force: true });
    });
    const plan = (name: string, hcl: string) => {
      const d = path.join(dir, name);
      spawnSync("mkdir", ["-p", d]);
      writeFileSync(path.join(d, "main.tf"), `terraform {\n  required_providers {\n    sightline = { source = "civilisedcoder/sightline" }\n  }\n}\n${providerBlock}${hcl}`);
      // Async on purpose: the validate route is served from this process, so the event loop must keep running.
      return new Promise<{ ok: boolean; out: string }>((resolve) => {
        const child = spawn("terraform", ["plan", "-input=false", "-no-color", "-refresh=false"], { cwd: d, env: env as NodeJS.ProcessEnv });
        let out = "";
        child.stdout.on("data", (b) => (out += b));
        child.stderr.on("data", (b) => (out += b));
        child.on("close", (code) => resolve({ ok: code === 0, out: out.replace(/\s*│\s*/g, " ") }));
      });
    };
    const report = (filter: string) => `resource "sightline_report" "r" {\n  name = "r"\n  params = "groupBy=service"\n  filter = ${JSON.stringify(filter)}\n  range = { kind = "month-to-date" }\n}\n`;
    const budget = (expr: string) => `resource "sightline_budget" "b" {\n  name = "b"\n  amount = 100\n  scope = {\n    kind = "filter"\n    values = []\n    expression = ${JSON.stringify(expr)}\n  }\n}\n`;
    const vtag = (filter: string) => `resource "sightline_virtual_tag" "v" {\n  key = "team"\n  default_value = "(unallocated)"\n  rules = [{\n    value = "data"\n    filter = ${JSON.stringify(filter)}\n  }]\n}\n`;

    it("valid expressions plan cleanly (report, budget scope, virtual tag rule)", async () => {
      const r = await plan("ok", report("tags.env = 'prod' AND NOT costs.service = 'AmazonEC2'") + budget("costs.service IN ('AmazonEC2') OR ai.team = 'ml'") + vtag("costs.service LIKE 'Amazon%' AND tags.team LIKE 'data-%'"));
      assert.ok(r.ok, r.out);
      assert.match(r.out, /3 to add, 0 to change, 0 to destroy/);
      assert.doesNotMatch(r.out, /not validated at plan time/i, "the server must actually have been asked");
    });
    it("a syntax error fails the plan with Sightline's message and column", async () => {
      const r = await plan("bad-report", report("costs.service = 'AmazonEC2' AND"));
      assert.equal(r.ok, false, r.out);
      assert.match(r.out, /Invalid filter expression/i);
      assert.match(r.out, /column 32/);
      const b = await plan("bad-budget", budget("tags.env = prod"));
      assert.equal(b.ok, false, b.out);
      assert.match(b.out, /column 12/);
    });
    it("rule filters must be one AND group; a filter= inside report params is refused at validate time", async () => {
      const v = await plan("bad-vtag", vtag("costs.service = 'A' OR costs.region = 'eu-west-2'"));
      assert.equal(v.ok, false, v.out);
      assert.match(v.out, /single AND group/);
      const p = await plan("bad-params", report("costs.service = 'A'").replace('params = "groupBy=service"', 'params = "groupBy=service&filter=x"'));
      assert.equal(p.ok, false, p.out);
      assert.match(p.out, /filter/);
    });
  });


  describe("Cost Explorer, Budgets", () => {
    it("reads month-to-date spend from Cost Explorer", async () => {
      const b = await fetchBillingAttribution({ currency: "USD" });
      assert.equal(b.source, "cost-explorer");
      assert.ok((b.monthlySpend ?? 0) >= 0);
    });
    it("runs an explorer query grouped by service", async () => {
      const end = new Date().toISOString().slice(0, 10);
      const start = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
      const r = await queryCostExplorer({ start, end, groupBy: "service", filters: {}, metric: "unblended", limit: 10 } as never, {});
      assert.ok(Array.isArray(r.rows));
      assert.equal(r.currency, "USD");
    });
    it("lists AWS Budgets", async () => {
      const b = await fetchAwsBudgets({ accountId: ACCOUNT });
      assert.ok(b.some((x) => x.name === "floci-monthly"), JSON.stringify(b));
    });
  });

  describe("Bedrock invocation logs (S3 with IAM enforcement)", () => {
    const day = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const window = () => ({ start: new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10), end: new Date().toISOString().slice(0, 10) });
    const roleClients = (): InvocationLogClients => ({
      s3: defaultS3Client,
      bedrock: (r, c) => new BedrockClient(awsConfig({ region: r, credentials: c })),
      ce: (c) => new CostExplorerClient(awsConfig({ region: "us-east-1", credentials: c })),
      cw: (r, c) => new CloudWatchClient(awsConfig({ region: r, credentials: c })),
    });
    it("reads only this account's log prefix through the assumed role, without keeping prompt text", async () => {
      const role = await assumeCustomerRole({ roleArn: ROLE, externalId: EXTERNAL_ID });
      const agg = new SliceAggregator(window());
      const r = await readDestination(
        { accountId: ACCOUNT, regions: ["us-east-1"], credentials: role.credentials },
        { region: "us-east-1", bucket: S.BEDROCK_LOG_BUCKET!, prefix: "bedrock" },
        window(),
        agg,
        roleClients(),
        { maxObjects: 100, maxObjectBytes: 1024 * 1024, budget: { objects: 100 } }
      );
      assert.equal(r.status.status, "ok", JSON.stringify(r));
      assert.equal(r.status.objectsRead, 1); // the data/ large-body object is never fetched
      assert.equal(agg.stats.kept, 2);
      const slices = [...agg.slices.values()];
      assert.deepEqual(slices.map((s) => s.metadata.team).sort(), ["search", "support"]);
      assert.ok(slices.every((s) => s.day === day()));
      assert.deepEqual(slices.map((s) => s.principal).sort(), ["alice", "app-role/worker-1"]);
      assert.doesNotMatch(JSON.stringify(slices), /FLOCI-PROMPT-SECRET/);
    });
    it("the role cannot read outside the log prefix, nor the large-body data/ objects", async () => {
      const role = await assumeCustomerRole({ roleArn: ROLE, externalId: EXTERNAL_ID });
      const s3 = new S3Client(awsConfig({ region: "us-east-1", credentials: role.credentials }));
      const B = S.BEDROCK_LOG_BUCKET!;
      await assert.rejects(s3.send(new GetObjectCommand({ Bucket: B, Key: "unrelated/private.json" })), /AccessDenied|not authorized|Forbidden/);
      await assert.rejects(s3.send(new GetObjectCommand({ Bucket: B, Key: `${S.BEDROCK_LOG_ROOT}/data/large-body.json` })), /AccessDenied|not authorized|Forbidden/);
      await assert.rejects(s3.send(new ListObjectsV2Command({ Bucket: B, Prefix: "unrelated/" })), /AccessDenied|not authorized|Forbidden/);
    });
    it("explicit destination end to end: never throws, reports the source and bill-match stats", async () => {
      const role = await assumeCustomerRole({ roleArn: ROLE, externalId: EXTERNAL_ID });
      const target = { accountId: ACCOUNT, regions: ["us-east-1"], credentials: role.credentials };
      const r = await enrichFromInvocationLogs(
        {
          ctx: { targets: [target], scope: "account", lookbackDays: 30, attributionTags: [], currency: "USD" },
          config: { mode: "explicit", destinations: [{ region: "us-east-1", bucket: S.BEDROCK_LOG_BUCKET!, prefix: "bedrock" }], metadataKeys: [], maxObjects: 100, maxObjectBytes: 1024 * 1024 },
          window: window(),
          services: ["Amazon Bedrock", "Claude Sonnet 4.6 (Amazon Bedrock Edition)"],
          payerAccountId: ACCOUNT,
          resolveLogModel: (id) => (/claude-sonnet-4-6/.test(id) ? "Claude Sonnet 4.6" : undefined),
          resolveUsageTypeModel: () => undefined,
        },
        roleClients()
      );
      assert.ok(r.summary, JSON.stringify(r.findings));
      assert.equal(r.summary.sources[0].objectsRead, 1);
      assert.equal(r.summary.tokensLogged, 8000);
      assert.equal(r.summary.parse.kept, 2);
      // Floci has no Bedrock billing data: nothing is split and totals are untouched.
      assert.equal(r.summary.costEnriched, 0);
      assert.doesNotMatch(JSON.stringify(r), /FLOCI-PROMPT-SECRET/);
    });
  });

  describe("Network flow cost (VPC topology + flow logs, IAM enforced)", () => {
    const BASE_ROLE = `arn:aws:iam::${ACCOUNT}:role/SightlineBaseOnly`;
    const s3Source = () => ({ source: "s3" as const, region: "us-east-1", bucket: S.FLOW_BUCKET!, prefix: "", hive: false });
    it("reads the topology through the assumed role with exactly the network-flow policy; the base role is denied those reads", async () => {
      const role = await assumeCustomerRole({ roleArn: ROLE, externalId: EXTERNAL_ID });
      const topo = await loadTopology(["us-east-1"], role.credentials);
      assert.deepEqual(topo.warnings, [], topo.warnings.join("; "));
      assert.equal(topo.enis.get(S.FLOW_ENI_B!)?.az, "us-east-1b");
      assert.equal(topo.enis.get(S.FLOW_ENI_DB!)?.resourceType, "RDS instance");
      assert.equal(topo.nats.get(S.FLOW_NAT!)?.az, "us-east-1a");
      assert.ok([...topo.enis.values()].some((e) => e.resourceType === "NAT gateway" && e.resourceId === S.FLOW_NAT), "NAT ENI mapped to its gateway");
      const rt = topo.routeTables.find((r) => r.id === S.FLOW_RT);
      assert.deepEqual(rt?.defaultRoute, { kind: "nat", id: S.FLOW_NAT });
      assert.ok((topo.prefixLists.get("us-east-1")?.s3.length ?? 0) > 0, "AWS-managed S3 prefix list read");
      assert.ok(topo.flowLogs.some((f) => f.resourceId === S.FLOW_VPC && f.destinationType === "s3"));
      const base = await assumeCustomerRole({ roleArn: BASE_ROLE, externalId: EXTERNAL_ID });
      const denied = await loadTopology(["us-east-1"], base.credentials);
      assert.match(denied.warnings.join(" "), /ec2:DescribeNetworkInterfaces denied/);
      assert.equal(denied.enis.size, 0);
    });
    it("S3 source reads only this account's vpcflowlogs prefix; other accounts and other keys are denied", async () => {
      const role = await assumeCustomerRole({ roleArn: ROLE, externalId: EXTERNAL_ID });
      const topo = await loadTopology(["us-east-1"], role.credentials);
      const r = await readS3Flows(s3Source(), networkFlowWindow(14), topo, { accountId: ACCOUNT, credentials: role.credentials });
      assert.equal(r.objectsRead, 1);
      assert.equal(r.rows.length, 5, "the REJECT record is skipped");
      assert.ok(r.fields.includes("flow_direction"));
      const s3 = new S3Client(awsConfig({ region: "us-east-1", credentials: role.credentials }));
      await assert.rejects(s3.send(new GetObjectCommand({ Bucket: S.FLOW_BUCKET!, Key: "unrelated/private.log.gz" })), /AccessDenied|not authorized|Forbidden/);
      await assert.rejects(s3.send(new ListObjectsV2Command({ Bucket: S.FLOW_BUCKET!, Prefix: "AWSLogs/111111111111/vpcflowlogs/" })), /AccessDenied|not authorized|Forbidden/);
      await assert.rejects(s3.send(new GetObjectCommand({ Bucket: S.FLOW_BUCKET!, Key: `AWSLogs/111111111111/vpcflowlogs/us-east-1/${S.FLOW_DAY}/other-account.log.gz` })), /AccessDenied|not authorized|Forbidden/);
    });
    it("end to end: Floci topology + S3 flow logs + a bill → attribution reconciles and a gateway endpoint is recommended", async () => {
      const role = await assumeCustomerRole({ roleArn: ROLE, externalId: EXTERNAL_ID });
      const r = await buildNetworkFlowReport({
        config: s3Source(),
        credentials: role.credentials,
        regions: ["us-east-1"],
        accountId: ACCOUNT,
        days: 14,
        deps: {
          // Floci's Cost Explorer has no data-transfer lines; the bill is injected (same shape as CUR / CE rows).
          bill: async () => {
            const { lines, raw } = toBillLines([
              { service: "AmazonEC2", usageType: "NatGateway-Bytes", usage: 60, cost: 2.7 },
              { service: "AmazonEC2", usageType: "DataTransfer-Regional-Bytes", usage: 50, cost: 0.5 },
              { service: "AmazonEC2", usageType: "NatGateway-Hours", usage: 336, cost: 15.12 },
            ]);
            return { summary: { source: "cost-explorer", currency: "USD", lines, warnings: [] }, raw };
          },
        },
      });
      const nat = r.directions.find((d) => d.direction === "nat")!;
      const xaz = r.directions.find((d) => d.direction === "inter-az")!;
      assert.equal(nat.observedGb, 60);
      assert.equal(nat.attributedCost, 2.7);
      assert.equal(xaz.observedGb, 40, "AZ-b S3 via the AZ-a NAT (20) + API ↔ DB both sides (10 + 10)");
      assert.equal(xaz.attributedCost, 0.4);
      assert.equal(xaz.unattributedCost, 0.1);
      assert.equal(r.byEni.find((b) => b.key === S.FLOW_ENI_A)?.gb["intra-az"], 5);
      const o = r.opportunities.find((x) => x.id === `netflow-gwe-us-east-1-${S.FLOW_VPC}-s3`);
      assert.ok(o, JSON.stringify(r.opportunities.map((x) => x.id)));
      assert.equal(Math.round(o.economics.estimatedMonthlySaving * 100) / 100, Math.round((2.7 + 0.2) * (365 / 12 / 14) * 100) / 100);
      assert.match(o.recommendation.implementation ?? "", new RegExp(`--route-table-ids ${S.FLOW_RT}`));
      assert.ok(r.coverage.some((c) => c.vpcId === S.FLOW_VPC && c.hasFlowLog));
    });
    it("Cost Explorer bill path runs read-only through the role (Floci has no transfer lines → nothing priced, volumes kept)", async () => {
      const role = await assumeCustomerRole({ roleArn: ROLE, externalId: EXTERNAL_ID });
      const b = await fetchCeTransfer(networkFlowWindow(14), { credentials: role.credentials });
      assert.equal(b.summary.source, "cost-explorer");
      assert.equal(b.summary.lines.filter((l) => l.cost > 0).length, 0);
      const r = await buildNetworkFlowReport({ config: s3Source(), credentials: role.credentials, regions: ["us-east-1"], accountId: ACCOUNT });
      assert.equal(r.totals.billedCost, 0);
      assert.match(r.warnings.join(" "), /no data-transfer charges/);
      assert.ok(r.byEni.length > 0);
    });
    it("Logs Insights and Athena flow sources submit read-only queries and surface Floci's unsupported-syntax / no-Docker failures", async () => {
      const role = await assumeCustomerRole({ roleArn: ROLE, externalId: EXTERNAL_ID });
      const topo = await loadTopology(["us-east-1"], role.credentials);
      await assert.rejects(
        readInsightsFlows({ source: "logs-insights", region: "us-east-1", logGroups: ["/floci/vpc-flow-logs"] }, networkFlowWindow(14), topo, { credentials: role.credentials, pollMs: 200, timeoutMs: 20_000 }),
        /Logs Insights query failed/
      );
      await assert.rejects(
        readAthenaFlows({ source: "athena", database: "flow_db", table: "vpc_flow_logs", workgroup: "primary", region: "us-east-1", partition: "none" }, networkFlowWindow(14), { timeoutMs: 20_000 }),
        (e: unknown) => e instanceof AthenaQueryError || /FAILED|failed/i.test(String(e))
      );
    });
  });


  describe("CUR path (S3 + Glue + Athena)", () => {
    it("submits the query to Athena and surfaces a failed execution as an error (Floci runs SQL only with Docker)", async () => {
      await assert.rejects(
        runAthenaQuery({ sql: "SELECT 1", parameters: [] } as never, { workgroup: "primary", region: "us-east-1", timeoutMs: 20_000, pollMs: 200 }),
        (e: unknown) => e instanceof AthenaQueryError || /FAILED|failed/i.test(String(e))
      );
    });
  });

  describe("Terraform against Floci", () => {
    const tfEnv = (): NodeJS.ProcessEnv => ({ ...process.env, TF_CLI_CONFIG_FILE: process.env.SIGHTLINE_TF_CLI_CONFIG_FILE, TF_IN_AUTOMATION: "1", CHECKPOINT_DISABLE: "1" });
    const tf = (args: string[], cwd: string) => {
      const r = spawnSync(process.env.SIGHTLINE_TERRAFORM_BIN ?? "terraform", args, { cwd, env: tfEnv(), encoding: "utf8", timeout: 300_000 });
      assert.equal(r.status, 0, `terraform ${args[0]}: ${r.stderr}`);
      return r.stdout;
    };
    const provider = (az = "eu-west-2a") => `terraform {
  required_providers {
    aws = { source = "hashicorp/aws" }
  }
}
provider "aws" {
  region                      = "eu-west-2"
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
  endpoints {
    ec2 = "${EP}"
    rds = "${EP}"
    sts = "${EP}"
  }
}
resource "aws_ebs_volume" "scratch" {
  availability_zone = "${az}"
  size              = 100
  type              = "gp2"
}
`;
    before(() => {
      assert.ok(process.env.SIGHTLINE_TF_CLI_CONFIG_FILE, "provider mirror config needed (no registry access)");
    });

    it("plan cost Action prices a real plan JSON (EC2, EBS, NAT, RDS)", () => {
      const d = mkdtempSync(path.join(os.tmpdir(), "sightline-floci-cost-"));
      try {
        writeFileSync(
          path.join(d, "main.tf"),
          provider().replace(/resource "aws_ebs_volume"[\s\S]*$/, "") +
            `resource "aws_instance" "web" {
  ami           = "ami-12345678"
  instance_type = "m5.large"
}
resource "aws_ebs_volume" "data" {
  availability_zone = "eu-west-2a"
  size              = 200
  type              = "gp3"
}
resource "aws_nat_gateway" "nat" {
  allocation_id = "eipalloc-00000000000000001"
  subnet_id     = "subnet-00000000000000001"
}
resource "aws_db_instance" "db" {
  identifier          = "floci-plan-db"
  engine              = "postgres"
  instance_class      = "db.m5.large"
  allocated_storage   = 100
  storage_type        = "gp3"
  username            = "sl"
  password            = "floci-only-not-a-secret"
  skip_final_snapshot = true
}
`
        );
        tf(["init", "-input=false", "-no-color"], d);
        tf(["plan", "-input=false", "-no-color", "-lock=false", "-out=p.tfplan"], d);
        writeFileSync(path.join(d, "plan.json"), tf(["show", "-json", "p.tfplan"], d));
        const out = path.join(d, "gh-output");
        writeFileSync(out, "");
        const r = spawnSync(process.execPath, [path.join(ROOT, "actions/terraform-plan-cost/dist/index.mjs")], {
          env: { PATH: process.env.PATH, "INPUT_PLAN-JSON": path.join(d, "plan.json"), INPUT_COMMENT: "false", GITHUB_OUTPUT: out } as unknown as NodeJS.ProcessEnv,
          encoding: "utf8",
        });
        assert.equal(r.status, 0, r.stderr + r.stdout);
        const kv = Object.fromEntries(readFileSync(out, "utf8").trim().split("\n").map((l) => l.split("=")));
        assert.equal(kv.currency, "USD");
        assert.equal(kv["unpriced-count"], "0", r.stdout);
        assert.ok(Number(kv["monthly-after"]) > 0 && Number(kv["monthly-before"]) === 0, JSON.stringify(kv));
      } finally {
        rmSync(d, { recursive: true, force: true });
      }
    });
  });

  it("never needed real AWS: no request left loopback", () => {
    // Every AWS client above was built with awsConfig(); child processes inherit a dead HTTPS proxy.
    assert.equal(process.env.HTTPS_PROXY, "http://127.0.0.1:9");
  });
});
