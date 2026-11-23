import { strict as assert } from "node:assert";
import { beforeEach, describe, it } from "node:test";
import { cookieFor, freshStores, req } from "@/lib/platform/__tests__/helpers";
import { GET as costsGet } from "@/app/api/aws/costs/route";
import { POST as createKey } from "@/app/api/admin/api-keys/route";
import { GET as validateGet, POST as validatePost } from "@/app/api/v1/filters/validate/route";
import { POST as reportsPost } from "@/app/api/v1/reports/route";
import { GET as reportGet, PUT as reportPut } from "@/app/api/v1/reports/[id]/route";
import { POST as budgetsPost } from "@/app/api/v1/budgets/route";
import { POST as vtagsPost } from "@/app/api/v1/virtual-tags/route";
import { GET as vtagGet } from "@/app/api/v1/virtual-tags/[id]/route";
import { reportQuery, reportFilterText } from "@/lib/reports/reports";
import { budgetQueries, budgetScopeText, validateBudget } from "@/lib/budgets/budgets";
import { evaluateBudgets } from "@/lib/budgets/service";
import { evaluateVirtualTag, parseVirtualTag } from "@/lib/allocation/virtual-tags";
import { openApiDocument } from "@/lib/public-api/openapi";

async function newKey(scopes: string[]) {
  const r = await createKey(req("/api/admin/api-keys", { method: "POST", cookie: await cookieFor("admin"), body: { name: "ci", scopes } }));
  assert.equal(r.status, 200);
  return ((await r.json()) as { key: string }).key;
}

const R = "start=2026-10-01&end=2026-10-08&demo=1";

describe("GET /api/aws/costs?filter=", () => {
  beforeEach(() => {
    freshStores();
  });
  it("filters demo cost data by an expression and echoes it back", async () => {
    const cookie = await cookieFor("viewer");
    const all = await (await costsGet(req(`/api/aws/costs?${R}`, { cookie }))).json();
    const res = await costsGet(req(`/api/aws/costs?${R}&filter=${encodeURIComponent("costs.service = 'AmazonEC2' OR costs.region LIKE 'us-%'")}`, { cookie }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.total > 0 && body.total < all.total);
    assert.deepEqual(body.groups.map((g: { group: string }) => g.group).sort(), ["AmazonBedrock", "AmazonEC2", "AmazonS3"]);
    assert.equal(body.query.filterExpression, "costs.service = 'AmazonEC2' OR costs.region LIKE 'us-%'");
  });
  it("returns 400 with a positioned message for a bad expression", async () => {
    const res = await costsGet(req(`/api/aws/costs?${R}&filter=${encodeURIComponent("costs.service = 'AmazonEC2' OR")}`, { cookie: await cookieFor("viewer") }));
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /Invalid filter: Expected a field.*column 31/);
  });
  it("CSV export honours the filter", async () => {
    const res = await costsGet(req(`/api/aws/costs?${R}&format=csv&filter=${encodeURIComponent("tags.team = 'orders'")}`, { cookie: await cookieFor("viewer") }));
    const csv = await res.text();
    assert.match(csv, /AmazonRDS/);
    assert.doesNotMatch(csv, /AmazonEC2/);
  });
});

describe("POST /api/v1/filters/validate", () => {
  beforeEach(() => {
    freshStores();
  });
  it("needs a key (any scope), validates and returns the canonical form", async () => {
    assert.equal((await validatePost(req("/api/v1/filters/validate", { method: "POST", body: { filter: "x" } }))).status, 401);
    const key = await newKey(["reports:read"]);
    const ok = await validatePost(req("/api/v1/filters/validate", { method: "POST", bearer: key, body: { filter: "service='AmazonEC2' and tags.name = 'env' and tags.value = 'prod'" } }));
    assert.equal(ok.status, 200);
    const b = await ok.json();
    assert.equal(b.valid, true);
    assert.equal(b.canonical, "costs.service = 'AmazonEC2' AND tags.env = 'prod'");
    assert.equal(b.usesClassicFilters, true);
    const bad = await validatePost(req("/api/v1/filters/validate", { method: "POST", bearer: key, body: { filter: "costs.service = " } }));
    assert.equal(bad.status, 400);
    const e = await bad.json();
    assert.equal(e.valid, false);
    assert.equal(e.position, 16);
    assert.equal(e.line, 1);
    assert.equal(e.column, 17);
    assert.match(e.error, /Expected a quoted value/);
    assert.equal((await validatePost(req("/api/v1/filters/validate", { method: "POST", bearer: key, body: { filter: 42 } }))).status, 400);
    const viaGet = await validateGet(req(`/api/v1/filters/validate?filter=${encodeURIComponent("tags.env IS NOT NULL OR costs.region LIKE 'eu-%'")}`, { bearer: key }));
    assert.equal(viaGet.status, 200);
    assert.equal((await viaGet.json()).branches, 2);
    assert.equal((await validateGet(req("/api/v1/filters/validate?filter=%28", { bearer: key }))).status, 400);
  });
  it("is documented in the OpenAPI document", () => {
    const doc = openApiDocument() as { paths: Record<string, unknown> };
    assert.ok(doc.paths["/api/v1/filters/validate"]);
  });
});

describe("saved reports with a filter expression", () => {
  beforeEach(() => {
    freshStores();
  });
  it("stores the expression verbatim beside params, runs it, and rejects bad ones with 400", async () => {
    const key = await newKey(["reports:write", "reports:read"]);
    const filter = "costs.service = 'AmazonEC2' OR tags.team = 'orders'";
    const created = await reportsPost(req("/api/v1/reports", { method: "POST", bearer: key, body: { name: "EC2 or orders", params: "groupBy=service", filter, range: { kind: "last-days", days: 7 } } }));
    assert.equal(created.status, 201);
    const rep = (await created.json()).report;
    assert.equal(rep.filter, filter);
    assert.equal(rep.params, "groupBy=service");
    const got = (await (await reportGet(req(`/api/v1/reports/${rep.id}`, { bearer: key }))).json()).report;
    assert.equal(got.filter, filter);
    assert.equal(reportQuery(got, new Date("2026-10-15T00:00:00Z")).where?.length, 2);
    const bad = await reportPut(req(`/api/v1/reports/${rep.id}`, { method: "PUT", bearer: key, body: { name: "x", params: "groupBy=service", filter: "costs.service = 'A' AND", range: { kind: "last-days", days: 7 } } }));
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /Invalid filter/);
  });
  it("a filter= inside params (explorer 'Save as report') is moved to the filter field", async () => {
    const key = await newKey(["reports:write"]);
    const created = await reportsPost(req("/api/v1/reports", { method: "POST", bearer: key, body: { name: "From explorer", params: `groupBy=region&filter=${encodeURIComponent("costs.region LIKE 'eu-%'")}`, range: { kind: "last-days", days: 7 } } }));
    const rep = (await created.json()).report;
    assert.equal(rep.params, "groupBy=region");
    assert.equal(rep.filter, "costs.region LIKE 'eu-%'");
    const clash = await reportsPost(req("/api/v1/reports", { method: "POST", bearer: key, body: { name: "x", params: "filter=costs.region%3D'a'", filter: "costs.region = 'b'", range: { kind: "last-days", days: 7 } } }));
    assert.equal(clash.status, 400);
  });
  it("classic report filters display as an expression (round trip)", () => {
    assert.equal(reportFilterText({ params: "groupBy=service&filter.service=AmazonEC2,AmazonRDS&tagKey=team&filter.tag=payments" }), "costs.service IN ('AmazonEC2', 'AmazonRDS') AND tags.team = 'payments'");
    assert.equal(reportFilterText({ params: "groupBy=service&filter.region=eu-west-2", filter: "costs.service = 'A' OR costs.service = 'B'" }), "costs.region = 'eu-west-2' AND (costs.service = 'A' OR costs.service = 'B')");
    assert.equal(reportFilterText({ params: "groupBy=service" }), "");
  });
});

describe("budgets scoped by a filter expression", () => {
  beforeEach(() => {
    freshStores();
  });
  it("validates the expression (400 via API) and stores it verbatim", async () => {
    const key = await newKey(["budgets:write"]);
    const expression = "costs.provider = 'aws' AND tags.team IN ('payments', 'orders')";
    const ok = await budgetsPost(req("/api/v1/budgets", { method: "POST", bearer: key, body: { name: "Pay+orders", amount: 100, scope: { kind: "filter", values: [], expression } } }));
    assert.equal(ok.status, 201);
    assert.equal((await ok.json()).budget.scope.expression, expression);
    const bad = await budgetsPost(req("/api/v1/budgets", { method: "POST", bearer: key, body: { name: "Bad", amount: 100, scope: { kind: "filter", values: [], expression: "tags.team = " } } }));
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /Invalid filter/);
    assert.throws(() => validateBudget({ name: "Empty", amount: 1, scope: { kind: "filter", values: [], expression: " " } }), /expression/);
  });
  it("evaluates deterministically on demo data, equal to the classic tag budget", async () => {
    const now = new Date("2026-10-15T12:00:00Z");
    const viaFilter = { id: "f", name: "f", amount: 100, alertPercent: 80, createdAt: "", scope: { kind: "filter" as const, values: [], expression: "tags.team = 'payments' OR tags.team = 'orders'" } };
    const viaTag = { id: "t", name: "t", amount: 100, alertPercent: 80, createdAt: "", scope: { kind: "tag" as const, tagKey: "team", values: ["payments", "orders"] } };
    assert.equal(budgetQueries(viaFilter, now).include.where?.length, 2);
    const { evaluations } = await evaluateBudgets([viaFilter, viaTag], { demo: true }, now);
    assert.ok(evaluations[0]!.actual > 0);
    assert.equal(evaluations[0]!.actual, evaluations[1]!.actual);
  });
  it("every scope kind displays as text, filter-capable ones as an expression", () => {
    assert.equal(budgetScopeText({ kind: "tag", tagKey: "team", values: ["ml"] }), "tags.team = 'ml'");
    assert.equal(budgetScopeText({ kind: "account", values: ["123456789012"] }), "costs.account_id = '123456789012' AND costs.provider = 'AWS'");
    assert.equal(budgetScopeText({ kind: "filter", values: [], expression: "costs.service = 'A'" }), "costs.service = 'A'");
    assert.equal(budgetScopeText({ kind: "total", values: [] }), "costs.provider = 'AWS'");
  });
});

describe("virtual tag rules written as a filter expression", () => {
  beforeEach(() => {
    freshStores();
  });
  it("compiles a rule filter to conditions and keeps the text", () => {
    const vt = parseVirtualTag({ key: "Team", rules: [{ value: "payments", filter: "costs.service IN ('AmazonEC2') AND tags.team LIKE 'pay%' AND costs.region NOT LIKE 'us-%'" }] }, "t");
    assert.equal(vt.rules[0]!.filter, "costs.service IN ('AmazonEC2') AND tags.team LIKE 'pay%' AND costs.region NOT LIKE 'us-%'");
    assert.deepEqual(vt.rules[0]!.conditions, [
      { dim: "service", op: "in", values: ["AmazonEC2"] },
      { dim: "tag", tagKey: "team", op: "glob", values: ["pay*"] },
      { dim: "region", op: "not_glob", values: ["us-*"] },
    ]);
    assert.equal(evaluateVirtualTag(vt, { date: "2026-10-01", service: "AmazonEC2", region: "eu-west-2", tags: { team: "payments" } }), "payments");
    assert.equal(evaluateVirtualTag(vt, { date: "2026-10-01", service: "AmazonEC2", region: "us-east-1", tags: { team: "payments" } }), "(unallocated)");
  });
  it("rejects OR across fields, virtual tag references and bad syntax", () => {
    assert.throws(() => parseVirtualTag({ key: "T", rules: [{ value: "x", filter: "costs.service = 'A' OR costs.region = 'r'" }] }, "t"), /single AND group/);
    assert.throws(() => parseVirtualTag({ key: "T", rules: [{ value: "x", filter: "vtags['vt-a'] = 'x'" }] }, "t"), /virtual tag/);
    assert.throws(() => parseVirtualTag({ key: "T", rules: [{ value: "x", filter: "costs.service =" }] }, "t"), /Rule 1: Invalid filter/);
    assert.throws(() => parseVirtualTag({ key: "T", rules: [{ value: "x", filter: "costs.service = 'A'", conditions: [{ dim: "service", op: "in", values: ["B"] }] }] }, "t"), /either/);
  });
  it("round-trips through the public API", async () => {
    const key = await newKey(["virtual-tags:write", "virtual-tags:read"]);
    const created = await vtagsPost(req("/api/v1/virtual-tags", { method: "POST", bearer: key, body: { key: "Env", rules: [{ value: "prod", filter: "tags.name = 'env' AND tags.value = 'prod'" }] } }));
    assert.equal(created.status, 201);
    const id = (await created.json()).virtualTag.id;
    const got = (await (await vtagGet(req(`/api/v1/virtual-tags/${id}`, { bearer: key }))).json()).virtualTag;
    assert.equal(got.rules[0].filter, "tags.name = 'env' AND tags.value = 'prod'");
    assert.deepEqual(got.rules[0].conditions, [{ dim: "tag", tagKey: "env", op: "in", values: ["prod"] }]);
    const bad = await vtagsPost(req("/api/v1/virtual-tags", { method: "POST", bearer: key, body: { key: "Env2", rules: [{ value: "prod", filter: "tags.value = 'prod'" }] } }));
    assert.equal(bad.status, 400);
  });
});
