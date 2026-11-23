import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchAwsBudgets, mapAwsBudget } from "../aws-budgets";
import { BudgetError, budgetQueries, dailyTotals, evaluateBudget, monthWindow, validateBudget, type SightlineBudget } from "../budgets";
import { demoBudgets, evaluateBudgets } from "../service";

const now = new Date("2026-10-15T12:00:00Z");
const budget = (amount: number, alertPercent = 80): SightlineBudget => ({ id: "b1", name: "All", amount, alertPercent, scope: { kind: "total", values: [] }, createdAt: now.toISOString() });
const days = (n: number, v: number) => Array.from({ length: n }, (_, i) => ({ date: `2026-10-${String(i + 1).padStart(2, "0")}`, cost: v }));

test("validateBudget accepts good input and rejects bad", () => {
  const b = validateBudget({ name: "Team ml", amount: 60, scope: { kind: "tag", tagKey: "team", values: ["ml"] } }, now);
  assert.equal(b.alertPercent, 80);
  assert.equal(b.scope.tagKey, "team");
  assert.throws(() => validateBudget({ name: "", amount: 1, scope: { kind: "total" } }), BudgetError);
  assert.throws(() => validateBudget({ name: "x", amount: -5, scope: { kind: "total" } }), BudgetError);
  assert.throws(() => validateBudget({ name: "x", amount: 5, scope: { kind: "tag", values: ["a"] } }), BudgetError);
  assert.throws(() => validateBudget({ name: "x", amount: 5, scope: { kind: "service", values: [] } }), BudgetError);
  assert.throws(() => validateBudget({ name: "x", amount: 5, scope: { kind: "module", values: ["azure"] } }), BudgetError);
});

test("monthWindow", () => {
  assert.deepEqual(monthWindow(now), { start: "2026-10-01", end: "2026-10-16", monthEnd: "2026-11-01", daysInMonth: 31, daysElapsed: 15 });
});

test("module budgets: llm = Bedrock, aws = total minus Bedrock (AWS bill only)", () => {
  const llm = budgetQueries({ scope: { kind: "module", values: ["llm"] } }, now);
  assert.deepEqual(llm.include.filters, { provider: ["AWS"], service: ["AmazonBedrock"] });
  assert.equal(llm.subtract, undefined);
  const aws = budgetQueries({ scope: { kind: "module", values: ["aws"] } }, now);
  assert.deepEqual(aws.include.filters, { provider: ["AWS"] });
  assert.deepEqual(aws.subtract?.filters, { provider: ["AWS"], service: ["AmazonBedrock"] });
  assert.deepEqual(dailyTotals([{ date: "d", cost: 10 }, { date: "d", cost: 5 }], [{ date: "d", cost: 3 }]), [{ date: "d", cost: 12 }]);
});

test("forecast = MTD + 7-day run rate; statuses", () => {
  // 14 complete days at 10/day plus a partial today of 4.
  const daily = [...days(14, 10), { date: "2026-10-15", cost: 4 }];
  const e = evaluateBudget(budget(400), daily, "USD", now);
  assert.equal(e.actual, 144);
  assert.equal(e.dailyRunRate, 10);
  assert.equal(e.forecast, 144 + 6 + 10 * 16);
  assert.equal(e.status, "ok"); // forecast 310/400 = 77.5% < 80% alert
  assert.equal(evaluateBudget(budget(400, 75), daily, "USD", now).status, "warn");
  assert.equal(evaluateBudget(budget(300), daily, "USD", now).status, "forecast-over");
  assert.equal(evaluateBudget(budget(100), daily, "USD", now).status, "over");
  assert.equal(evaluateBudget(budget(1000), daily, "USD", now).status, "ok");
  assert.match(e.basis, /7-day average/);
});

test("demo budgets evaluate against fixture data", async () => {
  const r = await evaluateBudgets(demoBudgets(), { demo: true });
  assert.equal(r.evaluations.length, 3);
  assert.equal(r.source, "fixture");
  for (const e of r.evaluations) assert.ok(e.actual >= 0 && e.forecast >= e.actual);
});

test("maps AWS Budgets read-only", async () => {
  const v = mapAwsBudget({ BudgetName: "m", BudgetLimit: { Amount: "200", Unit: "USD" }, CalculatedSpend: { ActualSpend: { Amount: "50" }, ForecastedSpend: { Amount: "220" } } });
  assert.equal(v.percentUsed, 25);
  assert.equal(v.forecastPercent, 110);
  const calls: unknown[] = [];
  const out = await fetchAwsBudgets({ accountId: "111122223333", client: { send: async (c) => (calls.push(c), { Budgets: [{ BudgetName: "a" }] }) } });
  assert.equal(out.length, 1);
  assert.equal((calls[0] as { input: { AccountId: string } }).input.AccountId, "111122223333");
});

test("virtual tag budgets: validated, queried by vtag, resolved server-side", async () => {
  const { saveVirtualTag } = await import("@/lib/allocation/store");
  assert.throws(() => validateBudget({ name: "VT", amount: 10, scope: { kind: "vtag", values: ["payments"] } }, now), BudgetError);
  const vt = await saveVirtualTag({ key: "Team", rules: [{ value: "payments", conditions: [{ dim: "tag", tagKey: "team", op: "in", values: ["payments"] }] }] }, "t");
  const b = { id: "v1", ...validateBudget({ name: "VT", amount: 100, scope: { kind: "vtag", vtagId: vt.id, values: ["payments"] } }, now) };
  const q = budgetQueries(b, now).include;
  assert.equal(q.vtagId, vt.id);
  assert.deepEqual(q.filters, { vtag: ["payments"] });
  assert.equal(q.vtag, undefined);
  const total = { ...b, id: "t1", scope: { kind: "total" as const, values: [] } };
  const r = await evaluateBudgets([b, total], { demo: true }, now);
  assert.ok(r.evaluations[0]!.actual > 0, "payments spend found");
  assert.ok(r.evaluations[0]!.actual < r.evaluations[1]!.actual, "subset of total");
  const missing = { ...b, scope: { ...b.scope, vtagId: "nope" } };
  await assert.rejects(() => evaluateBudgets([missing], { demo: true }, now), /Virtual tag not found/);
});

test("updateBudget replaces editable fields and keeps id + createdAt", async () => {
  const { createBudget, getBudget, updateBudget, deleteBudget, listBudgets } = await import("../service");
  const { freshStores } = await import("@/lib/platform/__tests__/helpers");
  const { getScanStore } = await import("@/lib/store");
  freshStores();
  const store = getScanStore();
  const created = await createBudget(store, { name: "Whole AWS bill", amount: 400, scope: { kind: "total", values: [] } }, now);
  assert.equal((await listBudgets(store)).length, 1);
  const updated = await updateBudget(store, created.id, { name: "Team ml", amount: 60, alertPercent: 75, scope: { kind: "tag", tagKey: "team", values: ["ml"] } }, new Date("2026-10-20T12:00:00Z"));
  assert.ok(updated);
  assert.equal(updated!.id, created.id);
  assert.equal(updated!.createdAt, created.createdAt);
  assert.equal(updated!.name, "Team ml");
  assert.equal(updated!.amount, 60);
  assert.equal(updated!.alertPercent, 75);
  assert.equal(updated!.scope.kind, "tag");
  assert.equal((await getBudget(store, created.id))!.name, "Team ml");
  assert.equal(await updateBudget(store, "00000000-0000-0000-0000-000000000000", { name: "x", amount: 1, scope: { kind: "total", values: [] } }), null);
  assert.equal(await deleteBudget(store, created.id), true);
  assert.equal((await listBudgets(store)).length, 0);
});
