import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GetCostAndUsageCommand } from "@aws-sdk/client-cost-explorer";
import { buildCeRequest, buildCurCostQuery, CostQueryError, evaluateFixtureQuery, fixtureCurLines, parseCostQuery, queryCosts, type CostQuery } from "@/lib/cost-data";
import { awsQueryOf, awsWhereOf } from "@/lib/cost-data/explorer";
import { fixtureAttrs, fixtureCost } from "@/lib/cost-data/fixtures";
import { FilterSyntaxError, matchesWhere, compileFilter } from "@/lib/filter-lang";

const NOW = new Date("2026-10-15T12:00:00Z");
const REF = { database: "sightline_cur", table: "cur_data" };
const q = (p: Record<string, string>): CostQuery => parseCostQuery(new URLSearchParams(p), NOW);
const R = { start: "2026-10-01", end: "2026-10-08" };
const sum = (rows: { cost: number }[]) => rows.reduce((s, r) => s + r.cost, 0);

describe("cost API: filter= expression", () => {
  it("a plain conjunction compiles to the classic filters", () => {
    const r = q({ ...R, filter: "costs.service IN ('AmazonEC2','AmazonRDS') AND tags.team = 'payments'" });
    assert.deepEqual(r.filters, { service: ["AmazonEC2", "AmazonRDS"], tag: ["payments"] });
    assert.equal(r.tagKey, "team");
    assert.equal(r.where, undefined);
    assert.equal(r.filterExpression, "costs.service IN ('AmazonEC2','AmazonRDS') AND tags.team = 'payments'");
  });
  it("OR / NOT / LIKE are carried as an OR of AND groups", () => {
    const r = q({ ...R, filter: "costs.service = 'AmazonS3' OR tags.team LIKE 'pay%'" });
    assert.equal(r.where?.length, 2);
    assert.deepEqual(r.filters, {});
  });
  it("is ANDed with filter.<dim> params; a clashing dimension stays in the OR model", () => {
    const r = q({ ...R, "filter.region": "eu-west-2", filter: "costs.region = 'us-east-1'" });
    assert.deepEqual(r.filters, { region: ["eu-west-2"] });
    assert.deepEqual(r.where, [[{ dim: "region", op: "in", values: ["us-east-1"] }]]);
  });
  it("does not hijack the group-by tag key", () => {
    const r = q({ ...R, groupBy: "tag", tagKey: "env", filter: "tags.team = 'payments'" });
    assert.equal(r.tagKey, "env");
    assert.deepEqual(r.where, [[{ dim: "tag", tagKey: "team", op: "in", values: ["payments"] }]]);
  });
  it("virtual tag references set vtag, and clash with a different vtag param", () => {
    const r = q({ ...R, filter: "vtags['vt-abc'] = 'payments'" });
    assert.equal(r.vtagId, "vt-abc");
    assert.deepEqual(r.filters.vtag, ["payments"]);
    assert.equal(q({ ...R, vtag: "vt-abc", groupBy: "vtag", filter: "vtags['vt-abc'] = 'payments'" }).vtagId, "vt-abc");
    assert.throws(() => q({ ...R, vtag: "vt-other", groupBy: "vtag", filter: "vtags['vt-abc'] = 'x'" }), /different virtual tag/);
    assert.throws(() => q({ ...R, vtag: "vt-abc", "filter.vtag": "a", filter: "vtags['vt-abc'] = 'x'" }), /both/);
  });
  it("syntax errors are 400 CostQueryErrors with a position", () => {
    try {
      q({ ...R, filter: "costs.service = 'A' AND" });
      assert.fail("should throw");
    } catch (e) {
      assert.ok(e instanceof FilterSyntaxError);
      assert.ok(e instanceof CostQueryError);
      assert.equal(e.status, 400);
      assert.match(e.message, /column 24/);
    }
  });
});

describe("CUR SQL for expressions (parameterised)", () => {
  it("binds every value; only allow-listed columns are interpolated", () => {
    const evil = "x') OR 1=1 --";
    const b = buildCurCostQuery(q({ ...R, filter: `costs.service = '${evil.replace(/'/g, "''")}' OR (costs.region LIKE 'eu-%' AND NOT tags.team IN ('a', 'b'))` }), REF);
    assert.ok(!b.sql.includes(evil));
    assert.ok(!b.sql.includes("eu-"));
    assert.equal((b.sql.match(/\?/g) ?? []).length, b.parameters.length);
    assert.ok(b.parameters.includes("'x'') OR 1=1 --'"));
    assert.ok(b.parameters.includes("'^eu-.*$'"));
    assert.match(b.sql, /AND \(\(COALESCE\(line_item_product_code, ''\) IN \(\?\)\) OR \(\(regexp_like\(COALESCE\(product_region_code, ''\), \?\)\) AND COALESCE\(element_at\(resource_tags, \?\), ''\) NOT IN \(\?, \?\)\)\)/);
  });
  it("NOT LIKE becomes NOT regexp_like; IS NULL compares the coalesced value", () => {
    const b = buildCurCostQuery(q({ ...R, filter: "costs.usage_type NOT LIKE '%Bytes' AND tags.env IS NULL" }), REF);
    assert.match(b.sql, /NOT \(regexp_like\(COALESCE\(line_item_usage_type, ''\), \?\)\)/);
    assert.match(b.sql, /COALESCE\(element_at\(resource_tags, \?\), ''\) IN \(\?\)/);
    assert.ok(b.parameters.includes("'user_env'"));
  });
});

describe("Cost Explorer for expressions", () => {
  it("pushes = / IN / NOT down as an And/Or/Not expression", () => {
    const req = buildCeRequest(awsQueryOf(q({ ...R, filter: "costs.service = 'AmazonEC2' OR (costs.region != 'us-east-1' AND tags.team IN ('a','b'))" })));
    assert.deepEqual(req.Filter, {
      Or: [
        { Dimensions: { Key: "SERVICE", Values: ["AmazonEC2"], MatchOptions: ["EQUALS"] } },
        { And: [{ Not: { Dimensions: { Key: "REGION", Values: ["us-east-1"], MatchOptions: ["EQUALS"] } } }, { Tags: { Key: "team", Values: ["a", "b"], MatchOptions: ["EQUALS"] } }] },
      ],
    });
    assert.deepEqual(req.GroupBy, [{ Type: "DIMENSION", Key: "SERVICE" }]);
  });
  it("untagged (IS NULL) uses ABSENT", () => {
    const req = buildCeRequest(awsQueryOf(q({ ...R, filter: "tags.env IS NULL" })));
    assert.deepEqual(req.Filter, { Tags: { Key: "env", MatchOptions: ["ABSENT"] } });
    const req2 = buildCeRequest(awsQueryOf(q({ ...R, filter: "tags.env IN ('', 'dev')" })));
    assert.deepEqual(req2.Filter, { Or: [{ Tags: { Key: "env", MatchOptions: ["ABSENT"] } }, { Tags: { Key: "env", Values: ["dev"], MatchOptions: ["EQUALS"] } }] });
  });
  it("LIKE is evaluated in memory on grouped results (needs its inputs as group-bys)", async () => {
    const query = awsQueryOf(q({ ...R, groupBy: "service", filter: "costs.region LIKE 'eu-%'" }));
    const req = buildCeRequest(query);
    assert.equal(req.Filter, undefined);
    assert.deepEqual(req.GroupBy, [{ Type: "DIMENSION", Key: "SERVICE" }, { Type: "DIMENSION", Key: "REGION" }]);
    const ce = {
      async send(cmd: unknown) {
        assert.ok(cmd instanceof GetCostAndUsageCommand);
        return {
          ResultsByTime: [
            {
              TimePeriod: { Start: "2026-10-01" },
              Groups: [
                { Keys: ["AmazonEC2", "eu-west-2"], Metrics: { UnblendedCost: { Amount: "5", Unit: "USD" } } },
                { Keys: ["AmazonEC2", "us-east-1"], Metrics: { UnblendedCost: { Amount: "7", Unit: "USD" } } },
              ],
            },
          ],
        };
      },
    };
    const res = await queryCosts(q({ ...R, filter: "costs.region LIKE 'eu-%'" }), { ce, credentials: (async () => ({ accessKeyId: "x", secretAccessKey: "y" })) as never });
    assert.equal(res.total, 5);
  });
  it("more than two inputs, or resource IDs, need CUR (422)", () => {
    assert.throws(() => buildCeRequest(awsQueryOf(q({ ...R, groupBy: "service", groupBy2: "account", filter: "costs.region LIKE 'eu-%'" }))), (e: unknown) => e instanceof CostQueryError && e.status === 422);
    assert.throws(() => buildCeRequest(awsQueryOf(q({ ...R, filter: "costs.resource_id = 'i-1' OR costs.service = 'A'" }))), (e: unknown) => e instanceof CostQueryError && e.status === 422);
  });
});

describe("provider / AI dimensions are resolved for AWS lines before the AWS query", () => {
  it("drops AWS when no branch can match an AWS line", () => {
    assert.equal(awsWhereOf(compileFilter("costs.provider = 'Datadog' OR ai.team = 'ml'").where), false);
  });
  it("removes conditions that are always true on AWS", () => {
    assert.deepEqual(awsWhereOf(compileFilter("costs.provider = 'aws' AND costs.service = 'A'").where), [[{ dim: "service", op: "in", values: ["A"] }]]);
    assert.equal(awsWhereOf(compileFilter("costs.provider = 'aws' OR costs.service = 'A'").where), undefined);
    assert.equal(awsWhereOf(compileFilter("ai.team IS NULL").where), undefined);
  });
});

describe("deterministic evaluation on fixture CUR lines", () => {
  it("equals a hand filter over the same lines", () => {
    const query = q({ ...R, filter: "(costs.service = 'AmazonEC2' AND tags.env = 'prod') OR costs.region LIKE 'us-%'" });
    const lines = fixtureCurLines(R.start, R.end);
    const expected = lines
      .filter((l) => (l.line_item_product_code === "AmazonEC2" && l.resource_tags.user_env === "prod") || l.product_region_code.startsWith("us-"))
      .reduce((s, l) => s + fixtureCost(l, "unblended"), 0);
    assert.ok(Math.abs(sum(evaluateFixtureQuery(query)) - expected) < 1e-9);
    assert.ok(expected > 0);
    for (const l of lines) assert.equal(matchesWhere(query.where, fixtureAttrs(l)), (l.line_item_product_code === "AmazonEC2" && l.resource_tags.user_env === "prod") || l.product_region_code.startsWith("us-"));
  });
  it("demo queryCosts applies the expression and NOT", async () => {
    const all = await queryCosts(q({ ...R }), { demo: true });
    const ec2 = await queryCosts(q({ ...R, filter: "costs.service = 'AmazonEC2'" }), { demo: true });
    const notEc2 = await queryCosts(q({ ...R, filter: "NOT costs.service = 'AmazonEC2'" }), { demo: true });
    assert.ok(ec2.total > 0 && notEc2.total > 0);
    assert.ok(Math.abs(ec2.total + notEc2.total - all.total) < 0.02);
  });
  it("custom-provider lines are filtered by the same expression", async () => {
    const custom = {
      async lines() {
        return [
          { attrs: { date: "2026-10-02", provider: "Datadog", service: "Infra Hosts", tags: { team: "obs" } }, billed: 10, effective: 10, currency: "USD" },
          { attrs: { date: "2026-10-02", provider: "Datadog", service: "Logs", tags: {} }, billed: 4, effective: 4, currency: "USD" },
        ];
      },
    };
    const res = await queryCosts(q({ ...R, groupBy: "provider", filter: "costs.provider = 'Datadog' AND (tags.team = 'obs' OR costs.service LIKE 'Log%')" }), { custom: custom as never });
    assert.equal(res.total, 14);
    assert.equal(res.source, "custom");
    const one = await queryCosts(q({ ...R, groupBy: "provider", filter: "costs.provider = 'Datadog' AND tags.team IS NULL" }), { custom: custom as never });
    assert.equal(one.total, 4);
  });
});
