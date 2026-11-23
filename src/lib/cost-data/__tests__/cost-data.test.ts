import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GetCostAndUsageCommand } from "@aws-sdk/client-cost-explorer";
import {
  GetQueryExecutionCommand,
  GetQueryResultsCommand,
  StartQueryExecutionCommand,
  StopQueryExecutionCommand,
} from "@aws-sdk/client-athena";
import {
  CostQueryError,
  billingPeriods,
  buildCeRequest,
  buildCurCostQuery,
  buildCurProbeQuery,
  costResultToCsv,
  curConfigFromEnv,
  curTagMapKey,
  evaluateFixtureQuery,
  fixtureCurLines,
  parseCostQuery,
  parseCurRows,
  queryCosts,
  runAthenaQuery,
  shapeResult,
  validateCurConfig,
  type CostQuery,
} from "@/lib/cost-data";
import { applyAwsPatch, awsChecklist, initialAwsSetup, SetupPatchError } from "@/lib/setup/state";

const NOW = new Date("2026-10-15T12:00:00Z");
const REF = { database: "sightline_cur", table: "cur_data" };
const CUR = { ...REF, workgroup: "sightline-cur", region: "us-east-1" };
const q = (p: Record<string, string | string[]>): CostQuery => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) for (const x of [v].flat()) sp.append(k, x);
  return parseCostQuery(sp, NOW);
};
const noSleep = async () => {};

/** Minimal Athena stub that answers from fixture rows and records calls. */
function athenaStub(opts: { rows?: string[][]; fail?: string; states?: string[] } = {}) {
  const calls: { name: string; input: Record<string, unknown> }[] = [];
  const states = [...(opts.states ?? ["RUNNING", "SUCCEEDED"])];
  return {
    calls,
    async send(cmd: unknown) {
      const c = cmd as { input: Record<string, unknown> };
      const name = (cmd as object).constructor.name;
      calls.push({ name, input: c.input });
      if (cmd instanceof StartQueryExecutionCommand) {
        if (opts.fail) throw Object.assign(new Error(opts.fail), { name: opts.fail });
        return { QueryExecutionId: "qid-1" };
      }
      if (cmd instanceof GetQueryExecutionCommand) {
        return { QueryExecution: { Status: { State: states.shift() ?? "SUCCEEDED" }, Statistics: { DataScannedInBytes: 2048 } } };
      }
      if (cmd instanceof StopQueryExecutionCommand) return {};
      if (cmd instanceof GetQueryResultsCommand) {
        const header = { Data: [{ VarCharValue: "usage_date" }, { VarCharValue: "grp" }, { VarCharValue: "cost" }, { VarCharValue: "currency" }] };
        return {
          ResultSet: {
            ResultSetMetadata: { ColumnInfo: [{ Name: "usage_date" }, { Name: "grp" }, { Name: "cost" }, { Name: "currency" }] },
            Rows: [header, ...(opts.rows ?? []).map((r) => ({ Data: r.map((v) => ({ VarCharValue: v })) }))],
          },
        };
      }
      throw new Error(`unexpected ${name}`);
    },
  };
}

describe("parseCostQuery (allow-list validation)", () => {
  it("defaults to the last 30 days grouped by service", () => {
    const r = q({});
    assert.equal(r.groupBy, "service");
    assert.equal(r.end, "2026-10-16");
    assert.equal(r.start, "2026-09-16");
    assert.equal(r.metric, "unblended");
    assert.equal(r.limit, 10);
  });
  it("rejects unknown dimensions, filters, metrics and bad dates", () => {
    assert.throws(() => q({ groupBy: "line_item_product_code" }), CostQueryError);
    assert.throws(() => q({ groupBy: "service; DROP TABLE x" }), CostQueryError);
    assert.throws(() => q({ "filter.sql": "1" }), CostQueryError);
    assert.throws(() => q({ metric: "blended" }), CostQueryError);
    assert.throws(() => q({ start: "2026-02-30", end: "2026-03-02" }), CostQueryError);
    assert.throws(() => q({ start: "2026-10-10", end: "2026-10-01" }), CostQueryError);
    assert.throws(() => q({ start: "2024-01-01", end: "2026-01-01" }), /limited/);
    assert.throws(() => q({ limit: "0" }), CostQueryError);
  });
  it("requires a valid tagKey for tag grouping/filters", () => {
    assert.throws(() => q({ groupBy: "tag" }), /tagKey/);
    assert.throws(() => q({ groupBy: "tag", tagKey: "team'; --" }), /tag key/);
    assert.equal(q({ groupBy: "tag", tagKey: "cost-center" }).tagKey, "cost-center");
  });
  it("splits and de-duplicates comma filters", () => {
    const r = q({ "filter.service": ["AmazonEC2,AmazonRDS", "AmazonEC2"] });
    assert.deepEqual(r.filters.service, ["AmazonEC2", "AmazonRDS"]);
  });
});

describe("buildCurCostQuery (parameterised SQL)", () => {
  it("binds every user value as a parameter and only interpolates allow-listed columns", () => {
    const evil = "x') OR 1=1 --";
    const b = buildCurCostQuery(q({ start: "2026-09-20", end: "2026-10-05", groupBy: "region", "filter.service": [evil, "AmazonEC2"] }), REF);
    assert.ok(!b.sql.includes(evil), "value must not be inlined");
    assert.ok(b.sql.includes("product_region_code AS grp") || b.sql.includes("NULLIF(product_region_code"));
    assert.ok(b.sql.includes('FROM "sightline_cur"."cur_data"'));
    assert.equal((b.sql.match(/\?/g) ?? []).length, b.parameters.length);
    assert.deepEqual(b.parameters.slice(0, 2), ["'2026-09'", "'2026-10'"]);
    assert.ok(b.parameters.includes("'x'') OR 1=1 --'"), "quotes are escaped inside the literal");
  });
  it("uses the CUR 2.0 resource_tags map for tags", () => {
    const b = buildCurCostQuery(q({ groupBy: "tag", tagKey: "team", "filter.tag": "payments" }), REF);
    assert.match(b.sql, /element_at\(resource_tags, \?\)/);
    assert.equal(b.parameters[0], "'user_team'");
    assert.equal(curTagMapKey("cost-center:app"), "user_cost_center_app");
  });
  it("rejects unsafe table identifiers", () => {
    assert.throws(() => buildCurCostQuery(q({}), { database: "db\"; drop", table: "t" }));
    assert.throws(() => buildCurProbeQuery({ database: "ok", table: "Bad-Name" }));
  });
  it("prunes by billing period", () => {
    assert.deepEqual(billingPeriods("2026-01-31", "2026-03-01"), ["2026-01", "2026-02"]);
    assert.deepEqual(billingPeriods("2026-10-01", "2026-10-02"), ["2026-10"]);
  });
});

describe("fixture CUR rows → shaped result", () => {
  it("groups, ranks, folds Other and totals deterministically", () => {
    const query = q({ start: "2026-10-01", end: "2026-10-08", groupBy: "service", limit: "2" });
    const r = shapeResult("fixture", query, evaluateFixtureQuery(query), "USD");
    assert.deepEqual(r.groups.map((g) => g.group), ["AmazonEC2", "AmazonRDS", "Other"]);
    const lines = fixtureCurLines("2026-10-01", "2026-10-08");
    const expected = lines.reduce((s, l) => s + l.line_item_unblended_cost, 0);
    assert.ok(Math.abs(r.total - expected) < 1e-6);
    assert.ok(Math.abs(r.groups.reduce((s, g) => s + g.total, 0) - r.total) < 1e-6);
    assert.equal(r.dates.length, 7);
  });
  it("applies filters and tag grouping like the SQL", () => {
    const query = q({ start: "2026-10-01", end: "2026-10-03", groupBy: "tag", tagKey: "team", "filter.account": "210987654321" });
    const groups = new Set(evaluateFixtureQuery(query).map((r) => r.group));
    assert.deepEqual([...groups].sort(), ["ml", "platform"]);
    const untagged = evaluateFixtureQuery(q({ start: "2026-10-01", end: "2026-10-02", groupBy: "tag", tagKey: "team", "filter.service": "AmazonS3" }));
    assert.equal(untagged[0]!.group, "(none)");
  });
  it("exports CSV with formula neutralisation", () => {
    const query = q({ start: "2026-10-01", end: "2026-10-02" });
    const r = shapeResult("cur", query, [{ date: "2026-10-01", group: "=HYPERLINK(1)", cost: 1.5 }, { date: "2026-10-01", group: 'a,"b"', cost: 2 }], "USD");
    const csv = costResultToCsv(r);
    assert.match(csv, /^date,service,cost_USD,metric,source\n/);
    assert.ok(csv.includes("'=HYPERLINK(1)"));
    assert.ok(csv.includes('"a,""b"""'));
  });
});

describe("Athena runner + CUR source", () => {
  it("passes ExecutionParameters and parses result pages", async () => {
    const stub = athenaStub({ rows: [["2026-10-01", "AmazonEC2", "3.5", "USD"], ["2026-10-01", "AmazonRDS", "1.25", "USD"], ["bad", "x", "1", "USD"]] });
    const query = q({ start: "2026-10-01", end: "2026-10-02" });
    const r = await queryCosts(query, { cur: CUR, athena: stub, athenaSleep: noSleep });
    assert.equal(r.source, "cur");
    assert.equal(r.total, 4.75);
    assert.equal(r.bytesScanned, 2048);
    const start = stub.calls.find((c) => c.name === "StartQueryExecutionCommand")!;
    assert.equal(start.input.WorkGroup, "sightline-cur");
    assert.ok(Array.isArray(start.input.ExecutionParameters));
  });
  it("stops and errors on timeout", async () => {
    const stub = athenaStub({ states: Array(100).fill("RUNNING") });
    await assert.rejects(runAthenaQuery({ sql: "SELECT 1", parameters: [] }, { workgroup: "w", region: "us-east-1", client: stub, sleep: noSleep, timeoutMs: -1 }), /timed out/);
    assert.ok(stub.calls.some((c) => c.name === "StopQueryExecutionCommand"));
  });
  it("detects mixed currencies", () => {
    assert.equal(parseCurRows([["2026-10-01", "a", "1", "USD"], ["2026-10-01", "b", "1", "EUR"]]).currency, "MIXED");
  });
});

describe("Cost Explorer fallback", () => {
  const ce = (calls: unknown[]) => ({
    async send(cmd: unknown) {
      assert.ok(cmd instanceof GetCostAndUsageCommand);
      calls.push((cmd as { input: unknown }).input);
      return {
        ResultsByTime: [
          { TimePeriod: { Start: "2026-10-01" }, Groups: [{ Keys: ["team$payments"], Metrics: { UnblendedCost: { Amount: "2.5", Unit: "USD" } } }, { Keys: ["team$"], Metrics: { UnblendedCost: { Amount: "1", Unit: "USD" } } }] },
        ],
      };
    },
  });
  it("is used when CUR isn't configured, with a warning", async () => {
    const calls: unknown[] = [];
    const r = await queryCosts(q({ start: "2026-10-01", end: "2026-10-02", groupBy: "tag", tagKey: "team" }), { ce: ce(calls) });
    assert.equal(r.source, "cost-explorer");
    assert.deepEqual(r.groups.map((g) => g.group), ["payments", "(none)"]);
    assert.ok(r.warnings.some((w) => w.includes("CUR 2.0")));
    assert.deepEqual((calls[0] as { GroupBy: unknown }).GroupBy, [{ Type: "TAG", Key: "team" }]);
  });
  it("falls back from a failing CUR query", async () => {
    const r = await queryCosts(q({ start: "2026-10-01", end: "2026-10-02", groupBy: "tag", tagKey: "team" }), { cur: CUR, athena: athenaStub({ fail: "AccessDeniedException" }), ce: ce([]) });
    assert.equal(r.source, "cost-explorer");
    assert.ok(r.warnings[0]!.includes("denied"));
  });
  it("refuses resource-level grouping (CUR only)", () => {
    assert.throws(() => buildCeRequest(q({ groupBy: "resource_id" })), (e: unknown) => e instanceof CostQueryError && e.status === 422);
  });
  it("builds AND filters", () => {
    const req = buildCeRequest(q({ "filter.service": "AmazonEC2", "filter.region": "eu-west-2" }));
    assert.ok(req.Filter && "And" in req.Filter);
  });
  it("demo mode never calls AWS", async () => {
    const r = await queryCosts(q({}), { demo: true, ce: { send: async () => assert.fail("no AWS in demo") } });
    assert.equal(r.source, "fixture");
  });
  it("no AWS credentials at all is a 409 'connect an account', not a 502 with SDK text (QA)", async () => {
    const noCreds = Object.assign(new Error("Could not load credentials from any providers"), { name: "CredentialsProviderError" });
    await assert.rejects(queryCosts(q({}), { ce: { send: async () => { throw noCreds; } } }), (e: unknown) => e instanceof CostQueryError && e.status === 409 && /No AWS account is connected/.test(e.message));
    await assert.rejects(queryCosts(q({}), { ce: { send: async () => { throw new Error("socket hang up"); } } }), (e: unknown) => e instanceof CostQueryError && e.status === 502);
  });
});

describe("CUR config + setup", () => {
  it("validates config and reads env", () => {
    assert.equal(validateCurConfig({ ...CUR, database: "Bad DB" }).ok, false);
    assert.equal(validateCurConfig(CUR).ok, true);
    assert.deepEqual(curConfigFromEnv({ SIGHTLINE_CUR_DATABASE: "sightline_cur", SIGHTLINE_CUR_WORKGROUP: "sightline-cur" } as unknown as NodeJS.ProcessEnv), { ...CUR });
    assert.equal(curConfigFromEnv({} as unknown as NodeJS.ProcessEnv), undefined);
  });
  it("setup patch stores CUR config, clears test state, and adds an optional checklist item", () => {
    const s = applyAwsPatch({ ...initialAwsSetup(), curTestOk: true }, { cur: CUR });
    assert.deepEqual(s.cur, CUR);
    assert.equal(s.curTestOk, undefined);
    assert.throws(() => applyAwsPatch(s, { cur: { ...CUR, table: "x; drop" } }), SetupPatchError);
    assert.equal(applyAwsPatch(s, { cur: null }).cur, undefined);
    const item = awsChecklist({ ...s, curTestOk: true }, { hasScan: false }).find((i) => i.id === "aws-cur")!;
    assert.equal(item.done, true);
    assert.equal(item.optional, true);
  });
});

describe("CUR deployment templates (least privilege)", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require("fs") as typeof import("fs");
  const cfn = fs.readFileSync("deploy/in-account/cur/cloudformation/sightline-cur.yaml", "utf8");
  const tf = fs.readFileSync("deploy/in-account/cur/terraform/main.tf", "utf8");
  const cfnPolicy = cfn.slice(cfn.indexOf("SightlineCurReadPolicy:"), cfn.indexOf("Outputs:"));
  const tfPolicy = tf.slice(tf.indexOf('data "aws_iam_policy_document" "sightline_cur_read"'), tf.indexOf('resource "aws_iam_policy" "sightline_cur_read"'));
  for (const [name, text] of [["CloudFormation", cfnPolicy], ["Terraform", tfPolicy]] as const) {
    it(`${name}: Sightline policy has no mutating actions except Athena results`, () => {
      assert.ok(text.length > 200);
      assert.doesNotMatch(text, /(Delete|Create|Update|Tag[A-Z]|Batch|glue:Start|PutBucket|"\*"|: "\*")/);
      const actions = [...text.matchAll(/(athena|glue|s3):[A-Za-z]+/g)].map((m) => m[0]);
      const writes = actions.filter((a) => /Put|Abort/.test(a));
      assert.ok(writes.length > 0 && text.includes("athena-results/*"));
      for (const a of actions.filter((x) => x.startsWith("athena:"))) assert.ok(a.match(/athena:(Start|Get|Stop)/), a);
    });
  }
  it("both templates export daily CUR 2.0 with resource IDs as Parquet", () => {
    for (const t of [cfn, tf]) {
      assert.match(t, /TIME_GRANULARITY:?\s*=?\s*"?DAILY/);
      assert.match(t, /INCLUDE_RESOURCES:?\s*=?\s*"TRUE"/);
      assert.match(t, /PARQUET/);
    }
  });
});
