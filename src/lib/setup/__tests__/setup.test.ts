import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, existsSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import {
  applyAwsPatch,
  applyLlmPatch,
  awsChecklist,
  awsSetupReady,
  initialAwsSetup,
  initialLlmSetup,
  isValidRoleArn,
  llmChecklist,
  toPublicAws,
  toPublicLlm,
  validateAwsStep,
  validateLlmStep,
  SetupPatchError,
  type AwsSetupState,
  type LlmSetupState,
} from "@/lib/setup/state";
import { classifyProbeError, runProbes, type ProbeDef } from "@/lib/setup/probes";
import { quickCreateUrl, roleActions, terraformSnippet, llmTerraformSnippet, generateExternalId, LLM_BEDROCK_ROLE_ACTIONS } from "@/lib/setup/role-template";
import {
  awsSetupStatus,
  issueExternalId,
  llmGuideScanOptions,
  llmSetupStatus,
  loadAwsSetup,
  loadLlmSetup,
  moduleScanOptions,
  patchAwsSetup,
  patchLlmSetup,
  runModuleScan,
  setupOverview,
  testAwsConnection,
  testBedrock,
  type SetupDeps,
} from "@/lib/setup/service";
import { FileScanStore, PgScanStore, setScanStoreForTests } from "@/lib/store";
import { classifyPath } from "@/lib/auth/route-access";
import { GET as overviewGET } from "@/app/api/setup/route";
import { GET as moduleGET, PUT as modulePUT } from "@/app/api/setup/[module]/route";
import { POST as externalIdPOST } from "@/app/api/setup/[module]/external-id/route";
import { POST as testPOST } from "@/app/api/setup/[module]/test/route";
import { POST as scanPOST } from "@/app/api/setup/[module]/scan/route";
import { POST as apiScanPOST } from "@/app/api/scan/route";
import { fakePgPool } from "@/lib/store/__tests__/helpers";
import type { RunScanOptions } from "@/lib/scan-engine/runner";
import type { ScanResult } from "@/lib/scan-engine/types";

const ARN = "arn:aws:iam::123456789012:role/SightlineReadOnly";
const BEDROCK_ARN = "arn:aws:iam::210987654321:role/SightlineBedrockReadOnly";
const SECRET = "setup-test-secret";
const ctx = (module: string) => ({ params: Promise.resolve({ module }) });

function testedAws(s = initialAwsSetup()): AwsSetupState {
  return { ...s, enabled: true, mode: "saas", roleArn: ARN, externalIdEnc: "sealed", externalIdMasked: "****abcd", testedAt: "2026-10-14T00:00:00Z", connectionId: "c1", probes: [] };
}
function verifiedLlm(s = initialLlmSetup()): LlmSetupState {
  return { ...s, enabled: true, source: "bedrock", bedrock: { ...s.bedrock, roleArn: BEDROCK_ARN, externalIdEnc: "sealed", verifiedAt: "2026-10-14T00:00:00Z", probes: [] }, attribution: { tagKeys: ["app"], acknowledged: true } };
}

describe("setup: AWS guide validation", () => {
  it("role step needs mode, External ID and a valid role ARN", () => {
    const v = validateAwsStep("role", initialAwsSetup());
    assert.ok(v.errors.mode && v.errors.externalId && v.errors.roleArn);
    assert.equal(validateAwsStep("role", testedAws()).ok, true);
    assert.equal(validateAwsStep("role", toPublicAws(testedAws())).ok, true, "works on the public shape too");
  });

  it("scope step: regions plus org filters (no account both included and excluded)", () => {
    const s = testedAws();
    assert.equal(validateAwsStep("scope", { ...s, regions: [] }).ok, false);
    const org = { ...s, scope: "organization" as const, org: { ...s.org, include: ["111111111111"], exclude: ["111111111111"] } };
    assert.match(validateAwsStep("scope", org).errors.filters!, /both included and excluded/);
  });

  it("test step needs a passing required permission; optional failures are fine", () => {
    const s = testedAws();
    assert.equal(validateAwsStep("test", s).ok, true);
    assert.match(validateAwsStep("test", { ...s, probes: [{ id: "ec2", label: "x", actions: [], status: "fail", required: true }] }).errors.test!, /required permission/);
    assert.equal(validateAwsStep("test", { ...s, probes: [{ id: "ce", label: "x", actions: [], status: "fail", required: false }] }).ok, true);
  });

  it("patches: shape-checked, org filters validated, can't skip ahead, server fields ignored", () => {
    const s = initialAwsSetup();
    assert.throws(() => applyAwsPatch(s, { regions: ["not a region"] }), SetupPatchError);
    assert.throws(() => applyAwsPatch(s, { mode: "admin" }), SetupPatchError);
    assert.throws(() => applyAwsPatch(s, { org: { include: ["123"] } }), SetupPatchError);
    assert.throws(() => applyAwsPatch(s, { org: { ouIds: ["ou-bad"] } }), SetupPatchError);
    assert.throws(() => applyAwsPatch(s, { step: "test" }), /Finish the role step/);
    assert.throws(() => applyAwsPatch(s, null), SetupPatchError);
    const o = applyAwsPatch(s, { org: { include: ["111111111111", "111111111111"], ouIds: ["ou-ab12-cdef3456"], memberRoleName: "Reader" } });
    assert.deepEqual(o.org.include, ["111111111111"]);
    assert.equal(o.org.memberRoleName, "Reader");
    const p = applyAwsPatch(s, { testedAt: "x", connectionId: "evil", completedAt: "x" } as unknown);
    assert.equal(p.testedAt, undefined);
    assert.equal(p.connectionId, undefined);
    assert.equal(p.completedAt, undefined);
    assert.equal(applyAwsPatch(testedAws(), { step: "scan" }).step, "scan");
  });

  it("changing the role ARN or scope invalidates the previous test", () => {
    const t = testedAws();
    assert.equal(applyAwsPatch(t, { roleArn: "arn:aws:iam::210987654321:role/Other" }).connectionId, undefined);
    assert.equal(applyAwsPatch(t, { scope: "organization" }).testedAt, undefined);
    assert.equal(applyAwsPatch(t, { roleArn: ARN }).connectionId, "c1");
  });

  it("role ARNs are validated", () => {
    assert.ok(isValidRoleArn(ARN));
    assert.ok(isValidRoleArn("arn:aws-us-gov:iam::123456789012:role/path/Name"));
    for (const bad of ["", "arn:aws:iam::123:role/x", "arn:aws:iam::123456789012:user/x", "arn:aws:s3:::bucket"]) assert.equal(isValidRoleArn(bad), false, bad);
  });
});

describe("setup: LLM guide validation (independent of AWS)", () => {
  it("source must be an active source; coming-soon sources are rejected", () => {
    const s = initialLlmSetup();
    assert.equal(validateLlmStep("source", s).ok, false);
    assert.throws(() => applyLlmPatch(s, { source: "openai" }), /LLM → Providers/);
    assert.throws(() => applyLlmPatch(s, { source: "nope" } as unknown), SetupPatchError);
    assert.equal(applyLlmPatch(s, { source: "bedrock" }).source, "bedrock");
  });

  it("dedicated Bedrock role needs External ID, role ARN and a passing test, with no AWS module", () => {
    const s = { ...initialLlmSetup(), source: "bedrock" as const };
    const v = validateLlmStep("connect", s, { awsReady: false });
    assert.ok(v.errors.externalId && v.errors.roleArn && v.errors.test);
    assert.equal(validateLlmStep("connect", verifiedLlm(), { awsReady: false }).ok, true);
    assert.equal(validateLlmStep("scan", verifiedLlm(), { awsReady: false }).ok, true);
  });

  it("reusing the AWS role is only allowed when the AWS module is connected", () => {
    const s = initialLlmSetup();
    assert.throws(() => applyLlmPatch(s, { bedrock: { roleMode: "reuse-aws" } }, { awsReady: false }), /AWS module first/);
    const r = applyLlmPatch(s, { bedrock: { roleMode: "reuse-aws" } }, { awsReady: true });
    assert.equal(r.bedrock.roleMode, "reuse-aws");
    assert.equal(validateLlmStep("connect", { ...r, bedrock: { ...r.bedrock, verifiedAt: "x" } }, { awsReady: true }).ok, true);
    assert.equal(awsSetupReady(undefined), false);
    assert.equal(awsSetupReady(testedAws()), true);
    assert.equal(awsSetupReady({ ...testedAws(), enabled: false }), false);
  });

  it("attribution and preferences are validated", () => {
    const s = verifiedLlm();
    assert.throws(() => applyLlmPatch(s, { attribution: { tagKeys: ["bad\nkey"] } }), SetupPatchError);
    assert.equal(validateLlmStep("attribution", { ...s, attribution: { tagKeys: [], acknowledged: false } }).ok, false);
    assert.throws(() => applyLlmPatch(s, { preferences: { monthlyBudget: -5 } }), SetupPatchError);
    assert.throws(() => applyLlmPatch(s, { preferences: { alertPct: 5 } }), SetupPatchError);
    assert.throws(() => applyLlmPatch(s, { preferences: { forecastHorizonMonths: 2 } }), SetupPatchError);
    const p = applyLlmPatch(s, { preferences: { monthlyBudget: 1234.567, alertPct: 90, forecastHorizonMonths: 6 } });
    assert.deepEqual(p.preferences, { monthlyBudget: 1234.57, alertPct: 90, forecastHorizonMonths: 6 });
    assert.equal(applyLlmPatch(p, { preferences: { monthlyBudget: null } }).preferences.monthlyBudget, undefined);
  });

  it("changing role ARN, mode or region invalidates the Bedrock test", () => {
    const s = verifiedLlm();
    assert.equal(applyLlmPatch(s, { bedrock: { roleArn: ARN } }).bedrock.verifiedAt, undefined);
    assert.equal(applyLlmPatch(s, { bedrock: { region: "eu-west-1" } }).bedrock.verifiedAt, undefined);
    assert.ok(applyLlmPatch(s, { bedrock: { region: "us-east-1" } }).bedrock.verifiedAt);
  });

  it("checklists are per module", () => {
    const a = awsChecklist(initialAwsSetup(), { hasScan: false });
    const l = llmChecklist(initialLlmSetup(), { hasScan: false });
    assert.ok(a.every((i) => i.module === "aws" && i.href.startsWith("/aws") ));
    assert.ok(l.every((i) => i.module === "llm"));
    assert.ok(a.some((i) => i.id === "aws-ce") && l.some((i) => i.id === "llm-budget"));
    assert.equal(llmChecklist(verifiedLlm(), { hasScan: true }).find((i) => i.id === "llm-scan")?.done, true);
  });
});

describe("setup: probes and role templates", () => {
  const def = (id: string, run: () => Promise<void>, extra: Partial<ProbeDef> = {}): ProbeDef => ({ id, label: id, actions: [`x:${id}`], module: "aws", required: true, hint: `fix ${id}`, run, ...extra });

  it("maps outcomes to pass / fail with hints / skipped", async () => {
    const denied = Object.assign(new Error("User arn:aws:sts::123456789012:assumed-role/x is not authorized"), { name: "AccessDeniedException" });
    const ce = Object.assign(new Error("User not enabled for cost explorer access"), { name: "DataUnavailableException" });
    const r = await runProbes(
      [def("ok", async () => {}), def("denied", async () => { throw denied; }), def("ce", async () => { throw ce; }, { required: false }), def("org", async () => { throw denied; }, { orgOnly: true })],
      { scope: "account" }
    );
    assert.deepEqual(r.map((p) => p.status), ["pass", "fail", "fail", "skipped"]);
    assert.equal(r[1]!.detail, "Access denied.");
    assert.match(r[2]!.hint!, /Launch Cost Explorer/);
    assert.equal(classifyProbeError(new Error("boom")), "other");
  });

  it("both roles are read-only; the LLM role is Bedrock-only; Terraform never embeds the ExternalId", () => {
    // budgets:ViewBudget is AWS Budgets' only read action (there is no Get/Describe IAM action).
    for (const a of [...roleActions(true), ...LLM_BEDROCK_ROLE_ACTIONS]) if (a !== "budgets:ViewBudget") assert.match(a.split(":")[1]!, /^(List|Describe|Get)/, a);
    assert.ok(LLM_BEDROCK_ROLE_ACTIONS.every((a) => /^(sts|bedrock|cloudwatch|ce):/.test(a)));
    assert.ok(!LLM_BEDROCK_ROLE_ACTIONS.some((a) => /Invoke/.test(a)));
    for (const tf of [terraformSnippet({ scannerPrincipalArn: "arn:aws:iam::111122223333:role/S", includeBedrock: false }), llmTerraformSnippet("arn:aws:iam::111122223333:role/S")]) {
      assert.match(tf, /var\.sightline_external_id/);
      assert.match(tf, /sensitive = true/);
    }
    assert.match(llmTerraformSnippet("arn:aws:iam::1:role/S"), /SightlineBedrockReadOnly/);
    for (const file of ["deploy/customer-role/sightline-read-only-role.yaml", "deploy/llm-bedrock-role/sightline-bedrock-read-only-role.yaml"]) {
      const tpl = readFileSync(path.join(process.cwd(), file), "utf8");
      assert.match(tpl, /NoEcho: true/);
      for (const m of tpl.matchAll(/- ([a-z0-9-]+):([A-Za-z]+)$/gm)) if ((m[1] !== "sts" || m[2] !== "AssumeRole") && m[0] !== "- budgets:ViewBudget") assert.match(m[2]!, /^(List|Describe|Get)/, m[0]);
    }
  });

  it("quick-create link only for https templates", () => {
    assert.equal(quickCreateUrl({ mode: "saas", region: "eu-west-1" }), null);
    const u = quickCreateUrl({ mode: "saas", region: "eu-west-1", templateUrl: "https://b.s3.amazonaws.com/t.yaml", externalId: "sl-abc", stackName: "SightlineBedrockReadOnly" })!;
    assert.match(u, /stackName=SightlineBedrockReadOnly/);
    assert.match(u, /param_ExternalId=sl-abc/);
    assert.notEqual(generateExternalId(), generateExternalId());
  });
});

describe("setup: per-module persistence, independence, scoped scans and auth", () => {
  const saved: Record<string, string | undefined> = {};
  let store: FileScanStore;
  const scans: RunScanOptions[] = [];
  const conns: unknown[] = [];
  let assumed: string[] = [];
  const fakeResult = (o: RunScanOptions): ScanResult =>
    ({ module: o.module, scanRun: { id: `run-${scans.length}`, module: o.module }, findings: [], opportunities: [], scannedAt: new Date().toISOString(), ...(o.module === "llm" ? { aiSpend: {} } : {}) }) as unknown as ScanResult;
  const deps: SetupDeps = {
    assume: async (i) => {
      assumed.push(i.roleArn);
      return { credentials: {} as never, accountId: i.roleArn.split(":")[4]!, assumedRoleArn: `${i.roleArn}/s`, region: i.region };
    },
    awsProbes: () => [
      { id: "ec2", label: "EC2", actions: ["ec2:DescribeVolumes"], module: "aws", required: true, hint: "", run: async () => {} },
      { id: "ce", label: "CE", actions: ["ce:GetCostAndUsage"], module: "aws", required: false, hint: "", run: async () => { throw Object.assign(new Error("not enabled for cost explorer"), { name: "DataUnavailableException" }); } },
    ],
    bedrockProbes: () => [{ id: "bedrock-models", label: "B", actions: [], module: "llm", required: true, hint: "", run: async () => {} }],
    saveConnection: (async (input: unknown) => {
      conns.push(input);
      return { id: "conn-1" };
    }) as never,
    explainerConfigured: async () => false,
    scan: async (o) => {
      scans.push(o);
      return fakeResult(o);
    },
  };

  before(() => {
    for (const k of ["SIGHTLINE_API_SECRET", "SIGHTLINE_LLM_STORE", "SIGHTLINE_LLM_PROVIDER", "SIGHTLINE_KMS_KEY_ID"]) saved[k] = process.env[k];
    process.env.SIGHTLINE_API_SECRET = SECRET;
    process.env.SIGHTLINE_LLM_STORE = "memory";
    process.env.SIGHTLINE_LLM_PROVIDER = "none";
    delete process.env.SIGHTLINE_KMS_KEY_ID;
  });
  beforeEach(() => {
    store = new FileScanStore(null);
    setScanStoreForTests(store);
    scans.length = 0;
    conns.length = 0;
    assumed = [];
  });
  after(() => {
    setScanStoreForTests(undefined);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("file store keeps one 0600 file per module; pg store keys by (tenant, module)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sl-setup-"));
    const fs = new FileScanStore(dir);
    await fs.saveSetupState("aws", { ...initialAwsSetup(), step: "scope" });
    assert.equal(existsSync(path.join(dir, "setup-llm.json")), false, "saving AWS doesn't create LLM state");
    await fs.saveSetupState("llm", { ...initialLlmSetup(), step: "attribution" });
    assert.equal(statSync(path.join(dir, "setup-aws.json")).mode & 0o777, 0o600);
    assert.equal(statSync(path.join(dir, "setup-llm.json")).mode & 0o777, 0o600);
    const fresh = new FileScanStore(dir);
    assert.equal((await fresh.getSetupState("aws"))?.step, "scope");
    assert.equal((await fresh.getSetupState("llm"))?.step, "attribution");
    await assert.rejects(() => fs.getSetupState("kubernetes" as never));

    const { pool } = fakePgPool();
    const pg = new PgScanStore(pool);
    assert.equal(await pg.getSetupState("aws"), undefined);
    await pg.saveSetupState("llm", { ...initialLlmSetup(), step: "preferences" });
    assert.equal(await pg.getSetupState("aws"), undefined, "LLM row doesn't satisfy AWS");
    assert.equal((await pg.getSetupState("llm"))?.step, "preferences");
    const sql = readFileSync(path.join(process.cwd(), "db/migrations/002_setup_state.sql"), "utf8");
    assert.match(sql, /PRIMARY KEY \(tenant_id, module_id\)/);
  });

  it("LLM setup and scan work end to end with the AWS module disabled", async () => {
    await patchLlmSetup(store, { source: "bedrock", enabled: true });
    const id = await issueExternalId(store, "llm");
    assert.equal(id.masked, `****${id.externalId.slice(-4)}`);
    await patchLlmSetup(store, { bedrock: { roleArn: BEDROCK_ARN, region: "us-west-2" } });
    const t = await testBedrock(store, deps);
    assert.equal(t.ok, true);
    assert.deepEqual(assumed, [BEDROCK_ARN], "uses the dedicated role, not an AWS module role");
    assert.equal(conns.length, 0, "the LLM guide never saves/replaces the AWS connection");
    for (const step of ["connect", "attribution", "preferences", "scan"] as const) await patchLlmSetup(store, { step, ...(step === "attribution" ? { attribution: { acknowledged: true } } : {}) });
    const r = await runModuleScan(store, "llm", deps);
    assert.equal(r.module, "llm");
    assert.equal(scans[0]!.module, "llm");
    assert.equal(scans[0]!.roleArn, BEDROCK_ARN);
    assert.equal(scans[0]!.externalId, id.externalId, "sealed ExternalId opened server-side only");
    assert.equal(scans[0]!.connectionId, undefined);
    assert.deepEqual(scans[0]!.regions, ["us-west-2"]);
    const aws = await awsSetupStatus(store);
    assert.equal(aws.state.enabled, false, "AWS module stays disabled");
    assert.equal(await store.getSetupState("aws"), undefined, "no AWS state was written");
    const llm = await llmSetupStatus(store, deps);
    assert.ok(llm.state.completedAt && llm.state.enabled);
    const pub = JSON.stringify(llm);
    assert.ok(!pub.includes(id.externalId) && !pub.includes("externalIdEnc"));
    assert.ok(!JSON.stringify(await store.getSetupState("llm")).includes(id.externalId), "plaintext never stored");
    const o = await setupOverview(store);
    assert.equal(o.redirectTo, "/llm/setup");
    assert.deepEqual(o.modules.map((m) => [m.id, m.enabled]), [["aws", false], ["llm", true]]);
  });

  it("AWS setup and scan work with the LLM module disabled, and never collect LLM spend", async () => {
    await patchAwsSetup(store, { mode: "saas" });
    const id = await issueExternalId(store, "aws");
    await patchAwsSetup(store, { roleArn: ARN, regions: ["eu-west-1", "us-east-1"], scope: "organization", org: { ouIds: ["ou-ab12-cdef3456"], exclude: ["333333333333"], memberRoleName: "Reader" } });
    await patchAwsSetup(store, { step: "scope" });
    await patchAwsSetup(store, { step: "test" });
    const t = await testAwsConnection(store, deps);
    assert.equal(t.ok, true);
    assert.equal(t.costExplorerEnabled, false, "Cost Explorer check reported");
    const conn = conns[0] as { kind: string; organization: { memberRoleName: string; ouIds: string[]; excludeAccounts: string[] }; externalId: string };
    assert.equal(conn.kind, "organization");
    assert.deepEqual(conn.organization, { memberRoleName: "Reader", excludeAccounts: ["333333333333"], ouIds: ["ou-ab12-cdef3456"] });
    assert.equal(conn.externalId, id.externalId);
    await patchAwsSetup(store, { step: "scan" });
    await runModuleScan(store, "aws", deps);
    assert.equal(scans[0]!.module, "aws");
    assert.equal(scans[0]!.connectionId, "conn-1");
    assert.deepEqual(scans[0]!.ouIds, ["ou-ab12-cdef3456"]);
    assert.equal(await store.getSetupState("llm"), undefined, "no LLM state was written");
    assert.equal((await llmSetupStatus(store, deps)).state.enabled, false);
    assert.equal((await setupOverview(store)).redirectTo, "/aws/setup");
  });

  it("LLM can reuse a tested AWS role (opt-in) and then scans with that connection", async () => {
    await store.saveSetupState("aws", { ...testedAws(), externalIdEnc: undefined });
    await assert.rejects(() => patchLlmSetup(store, { bedrock: { roleMode: "reuse-aws" } }).then(() => testBedrock(store, deps)), /Generate an External ID/);
    await issueExternalId(store, "aws");
    await store.saveSetupState("aws", { ...(await loadAwsSetup(store)), testedAt: "x", connectionId: "c1", probes: [] });
    assert.equal((await llmSetupStatus(store, deps)).awsReady, true);
    await patchLlmSetup(store, { source: "bedrock", bedrock: { roleMode: "reuse-aws" } });
    await testBedrock(store, deps);
    assert.deepEqual(assumed, [ARN]);
    await store.saveSetupState("llm", { ...(await loadLlmSetup(store)), attribution: { tagKeys: ["app"], acknowledged: true } });
    const opts = await moduleScanOptions(store, "llm");
    assert.equal(opts.connectionId, "c1");
    assert.equal(opts.module, "llm");
    assert.equal((await llmGuideScanOptions(store))?.connectionId, "c1");
  });

  it("disabling a module keeps its progress; both enabled = picker (no redirect)", async () => {
    await patchAwsSetup(store, { enabled: true, mode: "in-account" });
    await patchLlmSetup(store, { enabled: true, source: "bedrock" });
    assert.equal((await setupOverview(store)).redirectTo, null);
    await patchAwsSetup(store, { enabled: false });
    const o = await setupOverview(store);
    assert.equal(o.redirectTo, "/llm/setup");
    assert.equal((await loadAwsSetup(store)).mode, "in-account");
    assert.equal(o.autoShow, false);
    assert.equal((await setupOverview(new FileScanStore(null))).autoShow, true);
  });

  it("module scans refuse to run before the guide is complete", async () => {
    await assert.rejects(() => runModuleScan(store, "llm", deps), /LLM spend|Bedrock|External ID/);
    await assert.rejects(() => runModuleScan(store, "aws", deps), /runs|External ID|role ARN/);
    assert.equal(scans.length, 0);
  });

  it("every setup route and API is auth-gated, including unknown modules", async () => {
    for (const p of ["/setup", "/aws/setup", "/llm/setup"]) assert.equal(classifyPath(p), "private-page", p);
    for (const p of ["/api/setup", "/api/setup/aws", "/api/setup/llm/external-id", "/api/setup/llm/test", "/api/setup/aws/scan", "/api/setup/zzz"]) assert.equal(classifyPath(p), "private-api", p);
    const url = "http://localhost/api/setup";
    const noAuth = (method: string) => new Request(url, { method, body: method === "GET" ? undefined : "{}" });
    assert.equal((await overviewGET(noAuth("GET"))).status, 401);
    for (const m of ["aws", "llm", "zzz"]) {
      assert.equal((await moduleGET(noAuth("GET"), ctx(m))).status, 401);
      assert.equal((await modulePUT(noAuth("PUT"), ctx(m))).status, 401);
      assert.equal((await externalIdPOST(noAuth("POST"), ctx(m))).status, 401);
      assert.equal((await testPOST(noAuth("POST"), ctx(m))).status, 401);
      assert.equal((await scanPOST(noAuth("POST"), ctx(m))).status, 401);
    }
    assert.equal((await moduleGET(new Request(url, { headers: { authorization: "Bearer wrong" } }), ctx("aws"))).status, 401);
    assert.equal((await apiScanPOST(new Request("http://localhost/api/scan", { method: "POST", body: JSON.stringify({ module: "llm" }) }))).status, 401);
  });

  it("authorised module APIs: per-module state, validation, unknown module 404, no sealed values", async () => {
    const h = { authorization: `Bearer ${SECRET}`, "content-type": "application/json" };
    const llm = await modulePUT(new Request(`http://localhost/api/setup/llm`, { method: "PUT", headers: h, body: JSON.stringify({ source: "bedrock", enabled: true }) }), ctx("llm"));
    assert.equal(llm.status, 200);
    const aws = await moduleGET(new Request(`http://localhost/api/setup/aws`, { headers: h }), ctx("aws"));
    const awsBody = (await aws.json()) as { state: { enabled: boolean; step: string } };
    assert.equal(awsBody.state.enabled, false, "LLM patch didn't touch AWS");
    const bad = await modulePUT(new Request(`http://localhost/api/setup/aws`, { method: "PUT", headers: h, body: JSON.stringify({ regions: ["nope"] }) }), ctx("aws"));
    assert.equal(bad.status, 400);
    assert.equal((await moduleGET(new Request(`http://localhost/api/setup/zzz`, { headers: h }), ctx("zzz"))).status, 404);
    const id = await externalIdPOST(new Request(`http://localhost/api/setup/llm/external-id`, { method: "POST", headers: h }), ctx("llm"));
    const { externalId } = (await id.json()) as { externalId: string };
    const text = await (await moduleGET(new Request(`http://localhost/api/setup/llm`, { headers: h }), ctx("llm"))).text();
    assert.ok(!text.includes(externalId) && !text.includes("externalIdEnc"));
    const ov = await overviewGET(new Request(url(), { headers: h }));
    assert.equal(ov.status, 200);
    const badScan = await apiScanPOST(new Request("http://localhost/api/scan", { method: "POST", headers: h, body: JSON.stringify({ module: "gcp" }) }));
    assert.equal(badScan.status, 400);
    function url() {
      return "http://localhost/api/setup";
    }
  });

  it("public views never include sealed values", () => {
    assert.ok(!("externalIdEnc" in toPublicAws(testedAws())));
    assert.ok(!("externalIdEnc" in toPublicLlm(verifiedLlm()).bedrock));
  });
});
