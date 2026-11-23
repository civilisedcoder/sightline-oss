import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { rdsHourlyPrice, tieredIopsMonthly, EBS_PIOPS_USD, NAT_GATEWAY_USD } from "@/lib/billing/plan-cost-prices";
import { runCli, type CliDeps } from "../cli";
import { changeAction, estimatePlanCost, PlanCostError } from "../estimate";
import { upsertComment, type FetchLike } from "../post";
import { priceDbInstance, priceEbsVolume, priceEc2Instance, priceNatGateway } from "../pricers";
import { COMMENT_MARKER, commentMarker, renderComment } from "../render";
import { StateView } from "../state";
import type { PlanResourceChange, PriceOutcome, ResourceEstimate, TerraformPlanJson } from "../types";

const FIX = join(__dirname, "fixtures/plan-cost");
const load = (f: string) => JSON.parse(readFileSync(join(FIX, f), "utf8")) as TerraformPlanJson;
const CREATE = "create-eu-west-2.json";
const MIXED = "update-mixed.json";
const r2 = (n: number | undefined) => Math.round((n ?? NaN) * 100) / 100;
const byAddr = (changes: ResourceEstimate[], a: string) => {
  const c = changes.find((x) => x.address === a);
  assert.ok(c, `missing ${a}`);
  return c;
};

/** A one-sided view over hand-written attributes. */
function view(after: Record<string, unknown>, extra: Partial<PlanResourceChange["change"]> = {}): StateView {
  return StateView.of({ address: "x.y", type: "x", change: { actions: ["create"], before: null, after, ...extra } }, "after")!;
}
function usd(o: PriceOutcome): number {
  assert.equal(o.kind, "priced", JSON.stringify(o));
  return r2((o as { monthlyUsd: number }).monthlyUsd);
}

describe("plan cost: real `terraform show -json` create plan (eu-west-2 via var.region)", () => {
  const rep = estimatePlanCost(load(CREATE), { currency: "USD" });

  it("prices each supported resource from the verified tables", () => {
    // m5.large eu-west-2 $0.111/h × 730 + 30 GB gp3 × $0.0928
    assert.equal(r2(byAddr(rep.changes, "aws_instance.web").afterMonthly), r2(0.111 * 730 + 30 * 0.0928));
    // 200 GB gp3 + 3,000 IOPS above baseline × $0.0058
    assert.equal(r2(byAddr(rep.changes, "aws_ebs_volume.data").afterMonthly), r2(200 * 0.0928 + 3000 * 0.0058));
    // postgres db.m5.large Multi-AZ $0.412/h + 100 GB gp3 Multi-AZ × $0.266
    assert.equal(r2(byAddr(rep.changes, "aws_db_instance.db").afterMonthly), r2(0.412 * 730 + 100 * 0.266));
    assert.equal(r2(byAddr(rep.changes, "aws_nat_gateway.nat").afterMonthly), r2(0.05 * 730));
    // type omitted → gp2 assumed (EC2 API default), flagged medium
    const child = byAddr(rep.changes, "module.child.aws_ebs_volume.logs[1]");
    assert.equal(r2(child.afterMonthly), r2(50 * 0.116));
    assert.equal(child.confidence, "medium");
    assert.equal(child.region, "eu-west-2");
  });

  it("marks usage-based and unsupported resources instead of guessing, and treats free ones as free", () => {
    assert.equal(byAddr(rep.changes, "aws_cloudwatch_log_group.app").deltaMonthly, undefined);
    assert.equal(byAddr(rep.changes, "aws_cloudwatch_log_group.app").after?.kind, "usage");
    assert.match(byAddr(rep.changes, "aws_lambda_function.fn").notes.join(), /not priced by Sightline yet/);
    assert.equal(byAddr(rep.changes, "aws_security_group.sg").deltaMonthly, 0);
    assert.equal(rep.unpricedChanges, 2);
    assert.deepEqual(rep.regions, ["eu-west-2"]);
    assert.equal(r2(rep.deltaMonthly), r2(rep.afterMonthly));
    assert.equal(rep.beforeMonthly, 0);
  });

  it("converts to GBP with the configured rate only", () => {
    const gbp = estimatePlanCost(load(CREATE), { currency: "gbp", fxRate: 0.78 });
    assert.equal(gbp.currency, "GBP");
    assert.equal(r2(gbp.deltaMonthly), r2(rep.deltaMonthly * 0.78));
    assert.throws(() => estimatePlanCost(load(CREATE), { currency: "GBP" }), (e: Error) => e instanceof PlanCostError && /fx-rate/.test(e.message));
    assert.throws(() => estimatePlanCost({} as TerraformPlanJson, { currency: "USD" }), PlanCostError);
  });

  it("never echoes plan values other than priced attributes (the plan holds a password)", () => {
    const raw = readFileSync(join(FIX, CREATE), "utf8");
    assert.match(raw, /"password"/);
    const md = renderComment(estimatePlanCost(load(CREATE), { currency: "GBP", fxRate: 0.78 }));
    assert.doesNotMatch(md, /REDACTED|password|ami-/i);
    assert.match(md, /£/);
  });
});

describe("plan cost: updates, deletes, replacements and edge cases", () => {
  const rep = estimatePlanCost(load(MIXED), { currency: "USD" });

  it("prices before/after deltas for the IaC agent's change types", () => {
    const vol = byAddr(rep.changes, "aws_ebs_volume.data"); // gp2 → gp3, 500 GB
    assert.equal(r2(vol.deltaMonthly), r2(500 * (0.0928 - 0.116)));
    assert.equal(vol.confidence, "high");
    assert.ok(vol.notes.includes("type: gp2 → gp3"));
    const legacy = byAddr(rep.changes, "aws_instance.legacy"); // previous-gen m4 → m6i
    assert.equal(r2(legacy.deltaMonthly), r2((0.222 - 0.232) * 730));
    const bastion = byAddr(rep.changes, "aws_instance.bastion"); // t2 → t3
    assert.equal(r2(bastion.deltaMonthly), r2((0.0118 - 0.0132) * 730));
    assert.ok(bastion.after?.kind === "priced" && bastion.after.caveats.some((c) => /Burstable/.test(c)));
    const db = byAddr(rep.changes, "aws_db_instance.orders"); // r4 → r6g Multi-AZ, gp2 → gp3 storage
    const r4 = rdsHourlyPrice("eu-west-2", "mysql", "db.r4.large", true)!;
    assert.equal(r2(db.deltaMonthly), r2((0.501 - r4) * 730));
    const nat = byAddr(rep.changes, "aws_nat_gateway.b");
    assert.equal(nat.action, "delete");
    assert.equal(r2(nat.deltaMonthly), -36.5);
  });

  it("resolves the region from an aliased provider block", () => {
    const us = byAddr(rep.changes, "aws_ebs_volume.us");
    assert.equal(us.region, "us-east-1");
    assert.equal(r2(us.afterMonthly), 10);
  });

  it("leaves unpriceable changes out of the totals with a reason", () => {
    const reasons = (a: string) => byAddr(rep.changes, a).notes.join("; ");
    assert.match(reasons("aws_instance.gpu"), /no verified On-Demand price for g6e.xlarge in eu-west-2/);
    assert.equal(byAddr(rep.changes, "aws_instance.gpu").action, "replace");
    assert.match(reasons("aws_db_instance.erp"), /oracle-ee is not priced/);
    assert.match(reasons("aws_ebs_volume.secret_size"), /marked sensitive/);
    assert.match(reasons("aws_ebs_volume.edge"), /Local Zone/);
    assert.match(reasons("aws_cloudwatch_log_group.api"), /never expire → 30 days.*stored-log cost falls/);
    assert.equal(rep.unpricedChanges, 5);
    const pricedSum = rep.changes.reduce((a, c) => a + (c.deltaMonthly ?? 0), 0);
    assert.equal(r2(rep.deltaMonthly), r2(pricedSum));
  });

  it("skips data sources and no-ops, treats utility providers as free, and keeps project totals consistent", () => {
    assert.ok(!rep.changes.some((c) => c.address.startsWith("data.") || c.address === "aws_ebs_volume.keep"));
    assert.equal(byAddr(rep.changes, "random_id.suffix").deltaMonthly, 0);
    // The unchanged 1,000 GB gp3 volume appears in both project totals; the unpriced replacement in neither.
    assert.equal(r2(rep.projectBeforeMonthly - rep.projectAfterMonthly), r2(-rep.deltaMonthly));
    assert.ok(rep.projectBeforeMonthly > rep.beforeMonthly + 92);
  });

  it("maps Terraform action lists", () => {
    assert.equal(changeAction(["delete", "create"]), "replace");
    assert.equal(changeAction(["create", "delete"]), "replace");
    assert.equal(changeAction(["read"]), "no-op");
    assert.equal(changeAction(["forget"]), "no-op");
  });
});

describe("plan cost: pricers", () => {
  it("EBS gp3 performance, io1 and tiered io2", () => {
    assert.equal(usd(priceEbsVolume(view({ type: "gp3", size: 100, iops: 4000, throughput: 250 }), "us-east-1")), r2(100 * 0.08 + 1000 * 0.005 + 125 * 0.04));
    assert.equal(usd(priceEbsVolume(view({ type: "io1", size: 100, iops: 1000 }), "us-east-1")), r2(100 * 0.125 + 1000 * 0.065));
    assert.equal(r2(tieredIopsMonthly(70000, EBS_PIOPS_USD["us-east-1"]!.io2)), r2(32000 * 0.065 + 32000 * 0.0455 + 6000 * 0.03185));
    assert.equal(usd(priceEbsVolume(view({ type: "io2", size: 10, iops: 40000 }), "eu-west-2")), r2(10 * 0.145 + 32000 * 0.076 + 8000 * 0.0532));
    assert.equal(priceEbsVolume(view({ type: "io1", size: 100 }), "us-east-1").kind, "unpriced");
    assert.equal(priceEbsVolume(view({ type: "gp3" }, { after_unknown: { size: true } }), "us-east-1").kind, "unpriced");
    assert.equal(priceEbsVolume(view({ type: "gp3", size: 10 }), "ap-south-1").kind, "unpriced");
  });

  it("EC2: refuses Spot, dedicated tenancy, unknown type and missing region", () => {
    assert.equal(priceEc2Instance(view({ instance_type: "m5.large", instance_market_options: [{ market_type: "spot" }] }), "us-east-1").kind, "unpriced");
    assert.equal(priceEc2Instance(view({ instance_type: "m5.large", tenancy: "dedicated" }), "us-east-1").kind, "unpriced");
    assert.equal(priceEc2Instance(view({}, { after_unknown: { instance_type: true } }), "us-east-1").kind, "unpriced");
    const noRegion = priceEc2Instance(view({ instance_type: "m5.large" }), undefined);
    assert.ok(noRegion.kind === "unpriced" && /region not known/.test(noRegion.reason));
    // previous-generation type priced from the table
    assert.equal(usd(priceEc2Instance(view({ instance_type: "c3.large", root_block_device: [] }), "us-east-1")), r2(0.105 * 730));
  });

  it("RDS: API-default storage assumption, gp3 baseline above 400 GB, io1 IOPS", () => {
    const def = priceDbInstance(view({ engine: "postgres", instance_class: "db.t3.micro", allocated_storage: 20 }), "us-east-1");
    assert.equal(usd(def), r2(0.018 * 730 + 20 * 0.115));
    assert.ok(def.kind === "priced" && def.confidence === "medium" && def.caveats.some((c) => /assumed gp3/.test(c)));
    const big = priceDbInstance(view({ engine: "mysql", instance_class: "db.m5.large", allocated_storage: 500, storage_type: "gp3", iops: 15000, storage_throughput: 600 }), "eu-west-2");
    assert.equal(usd(big), r2(0.198 * 730 + 500 * 0.133 + 3000 * 0.023 + 100 * 0.093));
    const io1 = priceDbInstance(view({ engine: "mariadb", instance_class: "db.r5.large", allocated_storage: 100, storage_type: "io1", iops: 3000, multi_az: true }), "us-east-1");
    assert.equal(usd(io1), r2(rdsHourlyPrice("us-east-1", "mariadb", "db.r5.large", true)! * 730 + 100 * 0.25 + 3000 * 0.2));
    assert.equal(priceDbInstance(view({ engine: "aurora-postgresql", instance_class: "db.r6g.large" }), "us-east-1").kind, "unpriced");
  });

  it("NAT gateway hourly with the per-GB charge as a caveat", () => {
    const n = priceNatGateway(view({ connectivity_type: "private" }), "us-east-1");
    assert.equal(usd(n), r2(0.045 * 730));
    assert.ok(n.kind === "priced" && n.caveats.some((c) => /\$0\.045\/GB/.test(c)));
    assert.equal(priceNatGateway(view({ availability_mode: "regional" }), "us-east-1").kind, "unpriced");
  });

  it("price tables match the AWS Price List values they were generated from", () => {
    assert.equal(rdsHourlyPrice("eu-west-2", "postgres", "db.m5.large", false), 0.206);
    assert.equal(rdsHourlyPrice("eu-west-2", "postgres", "db.m5.large", true), 0.412);
    assert.equal(rdsHourlyPrice("us-east-1", "mysql", "db.t3.micro", false), 0.017);
    assert.equal(rdsHourlyPrice("us-east-1", "sqlserver-se", "db.m5.large", false), undefined);
    assert.deepEqual(NAT_GATEWAY_USD["eu-west-2"], { perHour: 0.05, perGbProcessed: 0.05 });
  });
});

describe("plan cost: PR comment", () => {
  it("starts with an invisible marker, escapes addresses and honours the threshold", () => {
    const plan = load(MIXED);
    plan.resource_changes!.push({ address: 'aws_ebs_volume.x["a|b`c"]', mode: "managed", type: "aws_ebs_volume", provider_name: "registry.terraform.io/hashicorp/aws", change: { actions: ["create"], before: null, after: { availability_zone: "eu-west-2a", type: "gp3", size: 1000 } } });
    const rep = estimatePlanCost(plan, { currency: "USD" });
    const md = renderComment(rep, { failOnIncrease: 1, thresholdBreached: true, title: "infra/prod" });
    assert.equal(md.split("\n")[0], commentMarker("infra/prod"));
    assert.notEqual(commentMarker("infra/prod"), COMMENT_MARKER);
    assert.match(md, /a\\\|b'c/);
    assert.match(md, /above this repo's threshold of \$1\.00/);
    assert.match(md, /<details>/);
    assert.doesNotMatch(renderComment(rep, { html: false }), /<details>|<sub>/);
  });

  it("says so when the plan changes nothing", () => {
    const md = renderComment(estimatePlanCost({ resource_changes: [] }, { currency: "USD" }));
    assert.match(md, /changes no resources/);
  });
});

type Call = { url: string; method: string; body?: string; auth?: string };
function fakeFetch(responses: Record<string, unknown>): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body, auth: init?.headers?.authorization });
    const key = Object.keys(responses).find((k) => `${method} ${url}`.startsWith(k));
    const body = key ? responses[key] : {};
    const status = body === 403 ? 403 : 200;
    return { ok: status === 200, status, json: async () => body, text: async () => (status === 200 ? "" : "Resource not accessible by integration") };
  };
  return { fetch, calls };
}

describe("plan cost: comment upsert (comment-only writes)", () => {
  const gh = { host: "github" as const, apiUrl: "https://api.github.com", repo: "acme/infra", prNumber: 7, token: "t0k" };

  it("GitHub: creates once, then edits its own comment in place", async () => {
    const body = `${COMMENT_MARKER}\nhello`;
    const a = fakeFetch({ "GET https://api.github.com/repos/acme/infra/issues/7/comments": [{ id: 1, body: `> ${COMMENT_MARKER}` }] });
    assert.equal(await upsertComment(gh, body, a.fetch), "created");
    assert.equal(a.calls.at(-1)!.method, "POST");
    const b = fakeFetch({ "GET https://api.github.com/repos/acme/infra/issues/7/comments": [{ id: 9, body: `${COMMENT_MARKER}\nold` }] });
    assert.equal(await upsertComment(gh, body, b.fetch), "updated");
    assert.deepEqual([b.calls.at(-1)!.method, b.calls.at(-1)!.url], ["PATCH", "https://api.github.com/repos/acme/infra/issues/comments/9"]);
    for (const c of [...a.calls, ...b.calls]) assert.match(c.url, /\/comments/);
    await assert.rejects(upsertComment(gh, "no marker", a.fetch), /marker/);
  });

  it("Bitbucket: updates its comment and never follows pagination to another host", async () => {
    const bb = { host: "bitbucket" as const, apiUrl: "https://api.bitbucket.org/2.0", workspace: "acme", repoSlug: "infra", prId: 3, token: "t0k" };
    const base = "https://api.bitbucket.org/2.0/repositories/acme/infra/pullrequests/3/comments";
    const f = fakeFetch({ [`GET ${base}?pagelen=100`]: { values: [{ id: 5, content: { raw: `${COMMENT_MARKER}\nold` } }] } });
    assert.equal(await upsertComment(bb, `${COMMENT_MARKER}\nnew`, f.fetch), "updated");
    assert.deepEqual([f.calls.at(-1)!.method, f.calls.at(-1)!.url], ["PUT", `${base}/5`]);
    const evil = fakeFetch({ [`GET ${base}?pagelen=100`]: { values: [], next: "https://evil.example.com/steal" } });
    assert.equal(await upsertComment(bb, `${COMMENT_MARKER}\nnew`, evil.fetch), "created");
    assert.ok(!evil.calls.some((c) => c.url.includes("evil")));
  });
});

function deps(env: Record<string, string>, f: FetchLike, files: Record<string, string> = {}) {
  const written: Record<string, string> = {};
  const d: CliDeps = {
    env,
    fetch: f,
    readFile: (p) => {
      if (p in files) return files[p]!;
      return readFileSync(p, "utf8");
    },
    writeFile: (p, s) => void (written[p] = s),
    appendFile: (p, s) => void (written[p] = (written[p] ?? "") + s),
  };
  return { d, written };
}

describe("plan cost: CLI / GitHub Action entry point", () => {
  const plan = join(FIX, MIXED);
  const ghEnv = { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "acme/infra", GITHUB_EVENT_PATH: "/ev.json", GITHUB_TOKEN: "t0k", GITHUB_STEP_SUMMARY: "/sum", GITHUB_OUTPUT: "/out", "INPUT_PLAN-JSON": plan, INPUT_CURRENCY: "GBP", "INPUT_FX-RATE": "0.8" };

  it("comments on the PR, writes the summary and step outputs, exits 0", async () => {
    const f = fakeFetch({ "GET https://api.github.com/repos/acme/infra/issues/42/comments": [] });
    const { d, written } = deps(ghEnv, f.fetch, { "/ev.json": JSON.stringify({ pull_request: { number: 42 } }) });
    const res = await runCli([], d);
    assert.equal(res.exitCode, 0);
    assert.equal(res.posted, "created");
    assert.match(written["/sum"]!, /Sightline cost estimate/);
    assert.match(written["/out"]!, /monthly-delta=-71\.\d\d\ncurrency=GBP|monthly-delta=-71\.\d\d/);
    assert.match(written["/out"]!, /unpriced-count=5/);
    assert.ok(f.calls.every((c) => c.auth === "Bearer t0k" && /\/issues\/(42\/)?comments/.test(c.url)));
  });

  it("fails on an increase above fail-on-increase, but not over a comment it can't post", async () => {
    const f = fakeFetch({ "GET https://api.github.com": 403 });
    const { d } = deps({ ...ghEnv, "INPUT_PLAN-JSON": join(FIX, CREATE), "INPUT_FAIL-ON-INCREASE": "100" }, f.fetch, { "/ev.json": JSON.stringify({ pull_request: { number: 1 } }) });
    const res = await runCli([], d);
    assert.equal(res.posted, "failed");
    assert.equal(res.exitCode, 1);
    assert.ok(res.logs.some((l) => l.startsWith("::warning::Could not post")));
    const ok = await runCli(["--fail-on-increase", "100000"], deps({ ...ghEnv, "INPUT_PLAN-JSON": join(FIX, CREATE) }, f.fetch, { "/ev.json": "{}" }).d);
    assert.equal(ok.exitCode, 0);
    assert.equal(ok.posted, "skipped"); // push event: no PR to comment on
  });

  it("exits 2 on bad input and needs an explicit FX rate for GBP", async () => {
    const f = fakeFetch({});
    assert.equal((await runCli(["--comment", "false"], deps({}, f.fetch).d)).exitCode, 2);
    const noFx = await runCli(["--plan-json", plan, "--currency", "GBP", "--comment", "false"], deps({}, f.fetch).d);
    assert.equal(noFx.exitCode, 2);
    assert.ok(noFx.logs[0]!.includes("fx-rate"));
    assert.equal((await runCli(["--plan-json", "/nope.json"], deps({}, f.fetch).d)).exitCode, 2);
    assert.equal(f.calls.length, 0);
  });

  it("Bitbucket Pipelines: uses the PR env and a plain-markdown comment", async () => {
    const base = "https://api.bitbucket.org/2.0/repositories/acme/infra/pullrequests/12/comments";
    const f = fakeFetch({ [`GET ${base}`]: { values: [] } });
    const env = { BITBUCKET_BUILD_NUMBER: "9", BITBUCKET_PR_ID: "12", BITBUCKET_WORKSPACE: "acme", BITBUCKET_REPO_SLUG: "infra", SIGHTLINE_BITBUCKET_TOKEN: "bb", SIGHTLINE_PLAN_JSON: plan };
    const res = await runCli([], deps(env, f.fetch).d);
    assert.equal(res.posted, "created");
    assert.doesNotMatch(res.comment!, /<details>/);
    assert.deepEqual(f.calls.map((c) => c.method), ["GET", "POST"]);
  });
});

describe("plan cost: bundled action", () => {
  it("dist/index.mjs is built from the current sources", () => {
    const root = join(__dirname, "../../../..");
    execFileSync(process.execPath, [join(root, "scripts/build-plan-cost-action.mjs"), "--check"], { cwd: root, stdio: "pipe" });
  });

  it("action.yml asks for nothing beyond the comment token", () => {
    const yml = readFileSync(join(__dirname, "../../../../actions/terraform-plan-cost/action.yml"), "utf8");
    assert.match(yml, /using: node24/);
    assert.match(yml, /main: dist\/index\.mjs/);
    assert.doesNotMatch(yml, /aws-access-key|secret|apply/i);
  });
});
