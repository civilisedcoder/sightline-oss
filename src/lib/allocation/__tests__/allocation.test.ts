import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freshStores } from "@/lib/platform/__tests__/helpers";
import { buildCurCostQuery, vtagCaseSql } from "@/lib/cost-data/cur-sql";
import { buildCeRequest, cePlan } from "@/lib/cost-data/cost-explorer-source";
import { evaluateFixtureQuery, fixtureAttrs, fixtureCost, fixtureCurLines } from "@/lib/cost-data/fixtures";
import { parseCostQuery } from "@/lib/cost-data/validate";
import type { CostQuery } from "@/lib/cost-data/types";
import { evaluateVirtualTag, globToRegex, NOT_YET, parseVirtualTag, VirtualTagConfigError, type VirtualTag } from "../virtual-tags";
import { computeShowback, parseAllocationPolicy, showbackToCsv, splitCents } from "../showback";
import { deleteVirtualTag, savePolicy, saveVirtualTag } from "../store";
import { previewVirtualTag, runnerFor } from "../service";

const REF = { database: "sightline_cur", table: "cur_data" };
const TEAM = (extra: Partial<Record<string, unknown>> = {}): VirtualTag =>
  parseVirtualTag(
    {
      key: "Team",
      rules: [
        { id: "r-db", value: "orders", conditions: [{ dim: "resource_id", op: "glob", values: ["arn:aws:rds:*:db:orders*"] }] },
        { id: "r-tag", value: "payments", conditions: [{ dim: "tag", tagKey: "team", op: "in", values: ["payments"] }] },
        { id: "r-acct", value: "platform", conditions: [{ dim: "account", op: "in", values: ["210987654321"] }, { dim: "service", op: "not_in", values: ["AmazonBedrock"] }] },
        { id: "r-shared", value: "shared", conditions: [{ dim: "service", op: "glob", values: ["Amazon*3"] }] },
      ],
      ...extra,
    },
    "t",
    undefined,
    new Date("2026-10-15T00:00:00Z")
  );
const cq = (p: Record<string, string>): CostQuery => parseCostQuery(new URLSearchParams(p));

describe("virtual tags: parse and evaluate", () => {
  it("validates rules", () => {
    assert.throws(() => parseVirtualTag({ key: "", rules: [] }, "t"), VirtualTagConfigError);
    assert.throws(() => parseVirtualTag({ key: "T", rules: [{ value: "x", conditions: [] }] }, "t"), /at least one condition/);
    assert.throws(() => parseVirtualTag({ key: "T", rules: [{ value: "x", conditions: [{ dim: "nope", op: "in", values: ["a"] }] }] }, "t"), /unknown dimension/);
    assert.throws(() => parseVirtualTag({ key: "T", rules: [{ value: "x", conditions: [{ dim: "tag", op: "in", values: ["a"] }] }] }, "t"), /tag key/);
    assert.throws(() => parseVirtualTag({ key: "T", backfill: false, effectiveFrom: "nope", rules: [] }, "t"), /effectiveFrom/);
  });
  it("glob escapes regex syntax and anchors", () => {
    const re = new RegExp(globToRegex("a.b*(c)?"));
    assert.ok(re.test("a.bXYZ(c)1"));
    assert.ok(!re.test("aXbXYZ(c)1"), ". is literal");
    assert.ok(!re.test("za.b(c)1"), "anchored");
    assert.ok(new RegExp(globToRegex("é*")).test("éa"));
  });
  it("first matching rule wins; default when nothing matches", () => {
    const vt = TEAM();
    const a = (x: Record<string, unknown>) => ({ date: "2026-10-01", tags: {}, ...x }) as never;
    assert.equal(evaluateVirtualTag(vt, a({ resource_id: "arn:aws:rds:eu-west-2:1:db:orders", tags: { team: "payments" } })), "orders", "precedence: rule 1 before rule 2");
    assert.equal(evaluateVirtualTag(vt, a({ tags: { team: "payments" } })), "payments");
    assert.equal(evaluateVirtualTag(vt, a({ account: "210987654321", service: "AmazonVPC" })), "platform");
    assert.equal(evaluateVirtualTag(vt, a({ account: "210987654321", service: "AmazonBedrock" })), "(unallocated)", "AND of conditions");
    assert.equal(evaluateVirtualTag(vt, a({ service: "AmazonS3" })), "shared");
  });
  it("backfill off: days before effectiveFrom are not tagged", () => {
    const vt = TEAM({ backfill: false, effectiveFrom: "2026-10-10" });
    assert.equal(evaluateVirtualTag(vt, { date: "2026-10-09", tags: { team: "payments" } }), NOT_YET);
    assert.equal(evaluateVirtualTag(vt, { date: "2026-10-10", tags: { team: "payments" } }), "payments");
  });
});

describe("virtual tags: CUR SQL", () => {
  it("compiles to a parameterised CASE in rule order; values never inlined", () => {
    const vt = TEAM({ rules: [{ id: "r-x", value: "o'brien", conditions: [{ dim: "service", op: "in", values: ["x'); DROP TABLE t; --"] }] }] });
    const f = vtagCaseSql(vt);
    const b = buildCurCostQuery({ ...cq({ start: "2026-10-01", end: "2026-10-08", groupBy: "vtag", vtag: vt.id }), vtag: vt }, REF);
    assert.ok(!b.sql.includes("DROP TABLE"), "values are parameters");
    assert.ok(b.parameters.includes("'x''); DROP TABLE t; --'"));
    assert.ok(b.parameters.includes("'o''brien'"));
    assert.ok(f.sql.startsWith("CASE"));
  });
  it("rule order is preserved and globs use regexp_like", () => {
    const b = buildCurCostQuery({ ...cq({ start: "2026-10-01", end: "2026-10-08", groupBy: "vtag", vtag: "x" }), vtag: TEAM() }, REF);
    assert.match(b.sql, /regexp_like/);
    const vals = b.parameters.filter((p) => ["'orders'", "'payments'", "'platform'", "'shared'"].includes(p));
    assert.deepEqual([...new Set(vals)], ["'orders'", "'payments'", "'platform'", "'shared'"]);
  });
  it("amortized / net amortized metrics and two group-bys", () => {
    const a = buildCurCostQuery(cq({ start: "2026-10-01", end: "2026-10-08", metric: "amortized", groupBy: "service", groupBy2: "region" }), REF);
    assert.match(a.sql, /savings_plan_savings_plan_effective_cost/);
    assert.match(a.sql, /reservation_effective_cost/);
    assert.match(a.sql, /GROUP BY 1, 2, 3/);
    const n = buildCurCostQuery(cq({ start: "2026-10-01", end: "2026-10-08", metric: "net_amortized", groupBy: "service" }), REF);
    assert.match(n.sql, /net_savings_plan_effective_cost/);
    assert.throws(() => cq({ start: "2026-10-01", end: "2026-10-08", groupBy: "service", groupBy2: "service" }));
    assert.throws(() => cq({ start: "2026-10-01", end: "2026-10-08", groupBy: "vtag" }), /vtag/);
  });
});

describe("virtual tags: in-memory (fixtures and Cost Explorer)", () => {
  it("fixture vtag grouping equals evaluating each line", () => {
    const vt = TEAM();
    const q = { ...cq({ start: "2026-10-01", end: "2026-10-08", groupBy: "vtag", vtag: vt.id }), vtag: vt };
    const rows = evaluateFixtureQuery(q);
    const want = new Map<string, number>();
    for (const l of fixtureCurLines(q.start, q.end)) {
      const v = evaluateVirtualTag(vt, fixtureAttrs(l));
      want.set(v, (want.get(v) ?? 0) + fixtureCost(l, "unblended"));
    }
    const got = new Map<string, number>();
    for (const r of rows) got.set(r.group, (got.get(r.group) ?? 0) + r.cost);
    assert.deepEqual([...got.keys()].sort(), [...want.keys()].sort());
    for (const [k, v] of want) assert.ok(Math.abs(got.get(k)! - v) < 1e-6, k);
    assert.deepEqual([...want.keys()].sort(), ["orders", "payments", "platform", "shared", "(unallocated)"].sort());
  });
  it("CE plan: resource-ID rules and >2 inputs are 422; tag + account fits", () => {
    const vt = TEAM();
    assert.throws(() => cePlan({ ...cq({ start: "2026-10-01", end: "2026-10-08", groupBy: "vtag", vtag: vt.id }), vtag: vt }), (e: Error & { status?: number }) => e.status === 422);
    const small = parseVirtualTag({ key: "T", rules: [{ value: "p", conditions: [{ dim: "tag", tagKey: "team", op: "in", values: ["payments"] }] }, { value: "q", conditions: [{ dim: "account", op: "in", values: ["1"] }] }] }, "t");
    const req = buildCeRequest({ ...cq({ start: "2026-10-01", end: "2026-10-08", groupBy: "vtag", vtag: small.id }), vtag: small });
    assert.equal(req.GroupBy.length, 2);
    assert.throws(() => cePlan({ ...cq({ start: "2026-10-01", end: "2026-10-08", groupBy: "vtag", groupBy2: "region", vtag: small.id }), vtag: small }), /two/);
    const two = buildCeRequest(cq({ start: "2026-10-01", end: "2026-10-08", groupBy: "service", groupBy2: "region", metric: "net_amortized" }));
    assert.deepEqual(two.Metrics, ["NetAmortizedCost"]);
    assert.equal(two.GroupBy.length, 2);
  });
  it("preview reports per-rule and per-value cost on demo data", async () => {
    freshStores();
    const p = await previewVirtualTag({ key: "Team", rules: [{ id: "r-a", value: "ec2", conditions: [{ dim: "service", op: "in", values: ["AmazonEC2"] }] }] }, { start: "2026-10-01", end: "2026-10-08" }, runnerFor({ demo: true } as never));
    const ec2 = p.values.find((v) => v.value === "ec2")!;
    assert.ok(ec2.cost > 0);
    assert.ok(Math.abs(p.rules[0]!.cost - ec2.cost) < 0.01);
    assert.ok(Math.abs(p.total - p.values.reduce((s, v) => s + v.cost, 0)) < 0.01);
  });
});

describe("showback", () => {
  const vt = TEAM();
  const policy = (pools: unknown[]) => parseAllocationPolicy({ name: "P", vtagId: vt.id, teams: [{ value: "payments", costCentre: "CC1" }, { value: "orders" }, { value: "platform" }], sharedPools: pools }, "t", [vt]);
  const byValue = new Map([["payments", 60], ["orders", 30], ["platform", 10], ["shared", 10.01], ["(unallocated)", 5]]);
  const ctx = { start: "2026-09-01", end: "2026-10-01", currency: "USD" };
  it("splitCents is exact (largest remainder)", () => {
    assert.deepEqual(splitCents(1001, [1, 1, 1]), [334, 334, 333]);
    assert.equal(splitCents(1001, [60, 30, 10]).reduce((a, b) => a + b, 0), 1001);
    assert.deepEqual(splitCents(100, [0, 0]), [50, 50]);
  });
  it("even, proportional and fixed splits reconcile to the cent", () => {
    for (const pool of [
      { name: "Shared", values: ["shared"], method: "even" },
      { name: "Shared", values: ["shared"], method: "proportional" },
      { name: "Shared", values: ["shared"], method: "fixed", percentages: { payments: 50, orders: 50 } },
    ]) {
      const r = computeShowback(policy([pool]), byValue, ctx);
      assert.equal(r.reconciled, true, pool.method);
      assert.equal(r.total, 115.01);
      assert.deepEqual(r.unassigned, [{ value: "(unallocated)", cost: 5 }]);
      const shared = r.lines.reduce((s, l) => s + Math.round(l.sharedTotal * 100), 0);
      assert.equal(shared, 1001);
    }
    const prop = computeShowback(policy([{ name: "Shared", values: ["shared"], method: "proportional" }]), byValue, ctx);
    assert.equal(prop.lines.find((l) => l.team === "payments")!.shared.Shared, 6.01);
    const fixed = computeShowback(policy([{ name: "Shared", values: ["shared"], method: "fixed", percentages: { payments: 50, orders: 50 } }]), byValue, ctx);
    assert.equal(fixed.lines.find((l) => l.team === "platform")!.sharedTotal, 0);
  });
  it("validates policies", () => {
    assert.throws(() => policy([{ name: "S", values: ["payments"], method: "even" }]), /team/i);
    assert.throws(() => policy([{ name: "S", values: ["shared"], method: "fixed", percentages: { payments: 50 } }]), /100/);
    assert.throws(() => parseAllocationPolicy({ name: "P", vtagId: "nope", teams: [{ value: "a" }] }, "t", [vt]), /virtual tag/);
  });
  it("CSV neutralises formulas", () => {
    const p = parseAllocationPolicy({ name: "P", vtagId: vt.id, teams: [{ value: "=cmd()" }], sharedPools: [] }, "t", [vt]);
    assert.match(showbackToCsv(computeShowback(p, new Map([["=cmd()", 1]]), ctx)), /\n'=cmd\(\)/);
  });
  it("a virtual tag used by a policy can't be deleted", async () => {
    const { platform } = freshStores();
    const v = await saveVirtualTag({ key: "Team", rules: [] }, "t", undefined, platform);
    await savePolicy({ name: "P", vtagId: v.id, teams: [{ value: "a" }], sharedPools: [] }, "t", undefined, platform);
    await assert.rejects(() => deleteVirtualTag(v.id, platform), /policy/i);
  });
});

describe("allocation routes (demo data)", () => {
  it("preview and showback (json + csv)", async () => {
    const { cookieFor, req } = await import("@/lib/platform/__tests__/helpers");
    freshStores();
    const editor = await cookieFor("editor");
    const { POST: create } = await import("@/app/api/virtual-tags/route");
    const { POST: preview } = await import("@/app/api/virtual-tags/preview/route");
    const body = { key: "Team", rules: [{ value: "payments", conditions: [{ dim: "tag", tagKey: "team", op: "in", values: ["payments"] }] }, { value: "shared", conditions: [{ dim: "service", op: "in", values: ["AmazonS3", "AmazonVPC"] }] }] };
    const pv = await preview(req("/api/virtual-tags/preview?demo=1", { method: "POST", cookie: editor, body }));
    assert.equal(pv.status, 200);
    assert.ok(((await pv.json()) as { values: unknown[] }).values.length >= 2);
    const vt = ((await (await create(req("/api/virtual-tags", { method: "POST", cookie: editor, body }))).json()) as { virtualTag: VirtualTag }).virtualTag;
    const { POST: createPolicy } = await import("@/app/api/allocation/route");
    const pr = await createPolicy(req("/api/allocation", { method: "POST", cookie: editor, body: { name: "P", vtagId: vt.id, teams: [{ value: "payments" }, { value: "(unallocated)" }], sharedPools: [{ name: "Shared", values: ["shared"], method: "even" }] } }));
    assert.equal(pr.status, 200);
    const pol = ((await pr.json()) as { policy: { id: string } }).policy;
    const { GET } = await import("@/app/api/allocation/[id]/showback/route");
    const viewer = await cookieFor("viewer");
    const sb = (await (await GET(req(`/api/allocation/${pol.id}/showback?start=2026-10-01&end=2026-10-08&demo=1`, { cookie: viewer }))).json()) as { reconciled: boolean; total: number };
    assert.equal(sb.reconciled, true);
    assert.ok(sb.total > 0);
    const csv = await GET(req(`/api/allocation/${pol.id}/showback?start=2026-10-01&end=2026-10-08&demo=1&format=csv`, { cookie: viewer }));
    assert.match(await csv.text(), /^team,cost_centre,owner,direct,shared:Shared,total/);
  });
});
