import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cookieFor, freshStores, req } from "@/lib/platform/__tests__/helpers";
import { parseCsv, CsvError } from "@/lib/custom-providers/csv";
import { FocusImportError, parseFocusCsv, parseFocusTime } from "@/lib/custom-providers/focus";
import { applyImport, clearMonth, createProvider, deleteProvider, getProvider, listImports, readMonth, updateProvider, CustomProviderError } from "@/lib/custom-providers/store";
import { customCostSource, type CustomCostLine, type CustomCostSource } from "@/lib/custom-providers/source";
import { awsQueryOf, queryCosts } from "@/lib/cost-data/explorer";
import { parseCostQuery } from "@/lib/cost-data/validate";
import { CostQueryError, type CostQuery } from "@/lib/cost-data/types";
import { budgetQueries, validateBudget } from "@/lib/budgets/budgets";
import { FilePlatformStore } from "@/lib/platform/store";
import { parseVirtualTag } from "@/lib/allocation/virtual-tags";
import { ACTIVE_MODULES, getModule } from "@/lib/modules/registry";

const NOW = new Date("2026-10-30T09:00:00Z");
const q = (p: Record<string, string | string[]>): CostQuery => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) for (const x of [v].flat()) sp.append(k, x);
  return parseCostQuery(sp, NOW);
};
const DD = { name: "Datadog", currency: "USD" };
const HEADER = "ChargePeriodStart,ChargePeriodEnd,BilledCost,EffectiveCost,BillingCurrency,ServiceName,SubAccountId,RegionId,SkuId,ResourceId,Tags";
const FOCUS = `${HEADER}
2026-10-01T00:00:00Z,2026-10-02T00:00:00Z,41.20,38.90,USD,Infrastructure Monitoring,org-main,us1,infra-hosts,,"{""team"":""platform""}"
2026-10-01T00:00:00Z,2026-10-02T00:00:00Z,12.75,12.75,USD,Log Management,org-main,us1,logs-gb,,"{""team"":""payments"",""env"":""prod""}"
2026-10-01T00:00:00Z,2026-11-01T00:00:00Z,310.00,300.00,USD,APM,org-main,us1,apm-hosts,,"{""team"":""payments""}"
`;
const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 1e6) / 1e6;
const errorsOf = (fn: () => unknown): string[] => {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof FocusImportError, String(e));
    return e.errors;
  }
  assert.fail("expected FocusImportError");
};

describe("CSV reader", () => {
  it("handles quotes, escaped quotes, embedded commas and newlines, CRLF and a BOM", () => {
    const t = parseCsv('\uFEFFa,b,c\r\n"x, y","say ""hi""","line1\nline2"\r\n1,2,3\r\n', 10);
    assert.deepEqual(t.header, ["a", "b", "c"]);
    assert.deepEqual(t.rows.map((r) => r.cells), [["x, y", 'say "hi"', "line1\nline2"], ["1", "2", "3"]]);
    assert.deepEqual(t.rows.map((r) => r.line), [2, 4]);
  });
  it("rejects ragged rows, unclosed quotes, stray quotes and too many rows", () => {
    assert.throws(() => parseCsv("a,b\n1\n", 10), (e: unknown) => e instanceof CsvError && /Line 2: expected 2 columns/.test(e.message));
    assert.throws(() => parseCsv('a,b\n"1,2\n', 10), /not closed/);
    assert.throws(() => parseCsv('a,b\n1x"y,2\n', 10), /quote appears in the middle/);
    assert.throws(() => parseCsv("a\n1\n2\n3\n", 2), /At most 2 data rows/);
  });
});

describe("FOCUS import parsing", () => {
  it("maps FOCUS columns, keeps tags, and spreads a monthly charge exactly over its days", () => {
    const p = parseFocusCsv(FOCUS, DD);
    assert.equal(p.rows, 3);
    assert.equal(p.spreadRows, 1);
    assert.equal(p.billed, 363.95);
    assert.equal(p.effective, 351.65);
    assert.deepEqual(p.months.map((m) => [m.month, m.partial]), [["2026-10", false]]);
    const oct = p.lines.get("2026-10")!;
    const apm = oct.filter((l) => l[1] === "APM");
    assert.equal(apm.length, 31);
    assert.equal(sum(apm.map((l) => l[7])), 310, "spread sums to the billed cost");
    assert.equal(sum(apm.map((l) => l[8])), 300);
    const logs = oct.find((l) => l[1] === "Log Management")!;
    assert.deepEqual(logs.slice(0, 7), ["2026-10-01", "Log Management", "org-main", "us1", "logs-gb", "", { team: "payments", env: "prod" }]);
    assert.equal(p.columns.billed, "BilledCost");
    assert.equal(p.warnings.length, 0);
  });

  it("books multi-day charges on the start day when spreading is off", () => {
    const p = parseFocusCsv(FOCUS, DD, { spread: false });
    const apm = p.lines.get("2026-10")!.filter((l) => l[1] === "APM");
    assert.deepEqual(apm.map((l) => [l[0], l[7]]), [["2026-10-01", 310]]);
    assert.equal(p.spreadRows, 0);
  });

  it("a charge spanning two months is split across both", () => {
    const p = parseFocusCsv(`date,ChargePeriodEnd,cost\n2026-10-31,2026-11-02,3\n`, DD);
    assert.deepEqual(p.months.map((m) => [m.month, m.billed]), [["2026-10", 1.5], ["2026-11", 1.5]]);
    assert.ok(p.warnings.some((w) => /2026-10 is partial/.test(w)));
  });

  it("accepts short aliases, defaults service to the provider name, aggregates identical lines and warns on missing EffectiveCost", () => {
    const p = parseFocusCsv("date,cost,service\n2026-10-03,1.5,\n2026-10-03,2.25,\n", DD);
    assert.deepEqual(p.lines.get("2026-10")!.map((l) => [l[0], l[1], l[7], l[8]]), [["2026-10-03", "Datadog", 3.75, 3.75]]);
    assert.ok(p.warnings.some((w) => /No EffectiveCost column/.test(w)));
  });

  it("converts offsets to UTC days and rejects ambiguous dates", () => {
    assert.equal(new Date(parseFocusTime("2026-10-01T23:30:00-02:00")!).toISOString(), "2026-10-02T01:30:00.000Z");
    assert.equal(parseFocusTime("01/10/2026"), null);
    assert.equal(parseFocusTime("2026-02-30"), null);
    assert.equal(parseFocusTime("2026-10-01T24:00:00Z"), null);
  });

  it("collects line-numbered errors and stores nothing", () => {
    const errs = errorsOf(() =>
      parseFocusCsv(
        `${HEADER}
01/10/2026,,1,,USD,A,,,,,
2026-10-01,,"1,234.50",,USD,A,,,,,
2026-10-01,,5,,EUR,A,,,,,
2026-10-01,,5,,USD,A,,,,,not-json
2026-10-05,2026-10-01,5,,USD,A,,,,,
`,
        DD
      )
    );
    assert.equal(errs.length, 5);
    assert.match(errs[0]!, /^Line 2: ChargePeriodStart "01\/10\/2026" is not an ISO 8601 date/);
    assert.match(errs[1]!, /^Line 3: BilledCost "1,234.50" is not a plain number/);
    assert.match(errs[2]!, /^Line 4: currency EUR differs from the provider's currency USD/);
    assert.match(errs[3]!, /^Line 5: Tags must be a JSON object/);
    assert.match(errs[4]!, /^Line 6: ChargePeriodEnd is before ChargePeriodStart/);
  });

  it("requires the date and cost columns and rejects duplicate mappings", () => {
    assert.throws(() => parseFocusCsv("BilledCost\n1\n", DD), /Missing the ChargePeriodStart/);
    assert.throws(() => parseFocusCsv("ChargePeriodStart\n2026-10-01\n", DD), /Missing the BilledCost/);
    assert.throws(() => parseFocusCsv("date,ChargePeriodStart,cost\n2026-10-01,2026-10-01,1\n", DD), /duplicates/);
    assert.throws(() => parseFocusCsv("date,cost\n", DD), /No data rows/);
  });

  it("allows credits (negative BilledCost) and ignores unknown columns", () => {
    const p = parseFocusCsv("date,cost,ChargeCategory,x_Custom\n2026-10-01,10,Usage,a\n2026-10-01,-2.5,Credit,b\n", DD);
    assert.equal(p.billed, 7.5);
    assert.deepEqual(p.ignoredColumns, ["ChargeCategory", "x_Custom"]);
  });
});

describe("custom provider store", () => {
  let platform: FilePlatformStore;
  beforeEach(() => {
    platform = freshStores().platform;
  });

  it("validates providers: AWS is reserved, names are unique, currency is ISO 4217", async () => {
    await createProvider(DD, "t", platform);
    await assert.rejects(createProvider({ name: "aws" }, "t", platform), /reserved/);
    await assert.rejects(createProvider({ name: "datadog" }, "t", platform), /already exists/);
    await assert.rejects(createProvider({ name: "Snowflake", currency: "dollars" }, "t", platform), /ISO 4217/);
    await assert.rejects(createProvider({ name: "" }, "t", platform), (e: unknown) => e instanceof CustomProviderError);
  });

  it("imports, makes an identical re-import a no-op, and replaces only the months a new file contains", async () => {
    const p = await createProvider(DD, "t", platform);
    const first = await applyImport(p.id, parseFocusCsv(FOCUS, DD), "t", platform);
    assert.equal(first.outcome, "applied");
    const nov = await applyImport(p.id, parseFocusCsv("date,cost,service\n2026-11-01,7,APM\n", DD), "t", platform);
    assert.deepEqual(nov.changes, [{ month: "2026-11", before: 0, after: 7 }]);

    const again = await applyImport(p.id, parseFocusCsv(FOCUS, DD), "t", platform);
    assert.equal(again.outcome, "unchanged");

    const corrected = FOCUS.replace("12.75,12.75", "20.00,20.00");
    const fix = await applyImport(p.id, parseFocusCsv(corrected, DD), "t", platform);
    assert.deepEqual(fix.changes, [{ month: "2026-10", before: 363.95, after: 371.2 }]);
    const after = (await getProvider(p.id, platform))!;
    assert.equal(after.months["2026-10"]!.billed, 371.2, "October replaced, not added to");
    assert.equal(after.months["2026-11"]!.billed, 7, "November untouched");
    assert.equal(sum((await readMonth(p.id, "2026-10", platform)).map((l) => l[7])), 371.2);
    assert.deepEqual((await listImports(p.id, platform)).map((r) => r.outcome), ["applied", "unchanged", "applied", "applied"]);

    await assert.rejects(updateProvider(p.id, { currency: "EUR" }, platform), /can't change once data is imported/);
    assert.equal(await clearMonth(p.id, "2026-11", platform), true);
    assert.deepEqual(await readMonth(p.id, "2026-11", platform), []);
    assert.deepEqual(await deleteProvider(p.id, platform), ["2026-10"]);
    assert.deepEqual(await readMonth(p.id, "2026-10", platform), []);
    assert.equal(await getProvider(p.id, platform), undefined);
  });

  it("the cost source returns lines in range with the provider name", async () => {
    const p = await createProvider(DD, "t", platform);
    await applyImport(p.id, parseFocusCsv(FOCUS, DD), "t", platform);
    const lines = await customCostSource(platform).lines("2026-10-01", "2026-10-03");
    assert.equal(lines.length, 4); // 2 daily lines on the 1st + APM on the 1st and 2nd
    assert.ok(lines.every((l) => l.attrs.provider === "Datadog" && l.currency === "USD"));
  });
});

describe("custom providers in cost queries", () => {
  const ceCalls: unknown[] = [];
  const ce = {
    async send(cmd: { input: unknown }) {
      ceCalls.push(cmd.input);
      return { ResultsByTime: [{ TimePeriod: { Start: "2026-10-01" }, Groups: [{ Keys: ["AmazonEC2"], Metrics: { UnblendedCost: { Amount: "10", Unit: "USD" }, AmortizedCost: { Amount: "8", Unit: "USD" } } }] }] };
    },
  };
  const line = (provider: string, cost: number, extra: Partial<CustomCostLine["attrs"]> = {}, currency = "USD"): CustomCostLine => ({
    attrs: { date: "2026-10-01", service: `${provider} svc`, account: "org", region: "", usage_type: "", resource_id: "", tags: {}, provider, ...extra },
    billed: cost,
    effective: cost / 2,
    currency,
  });
  const src = (lines: CustomCostLine[]): CustomCostSource => ({ lines: async () => lines });
  const R = { start: "2026-10-01", end: "2026-10-02" };
  beforeEach(() => {
    ceCalls.length = 0;
  });

  it("strips the provider dimension before AWS sees the query", () => {
    assert.deepEqual(awsQueryOf(q({ ...R, groupBy: "provider" })).groupBy, "service");
    const two = awsQueryOf(q({ ...R, groupBy: "provider", groupBy2: "region", "filter.provider": "AWS" }));
    assert.equal(two.groupBy, "region");
    assert.equal(two.groupBy2, undefined);
    assert.deepEqual(two.filters, {});
    assert.equal(awsQueryOf(q({ ...R, groupBy: "service", groupBy2: "provider" })).groupBy2, undefined);
  });

  it("groups AWS and custom providers side by side", async () => {
    const r = await queryCosts(q({ ...R, groupBy: "provider" }), { ce, custom: src([line("Datadog", 4), line("Snowflake", 2.5)]) });
    assert.deepEqual(r.groups, [{ group: "AWS", total: 10 }, { group: "Datadog", total: 4 }, { group: "Snowflake", total: 2.5 }]);
    assert.equal(r.total, 16.5);
    assert.equal(r.source, "cost-explorer");
    assert.deepEqual(r.customProviders, ["Datadog", "Snowflake"]);
    const svc = await queryCosts(q({ ...R, groupBy: "service", groupBy2: "provider" }), { ce, custom: src([line("Datadog", 4)]) });
    assert.deepEqual(svc.groups.map((g) => g.group), ["AmazonEC2 · AWS", "Datadog svc · Datadog"]);
  });

  it("a provider filter without AWS skips the AWS query entirely", async () => {
    const r = await queryCosts(q({ ...R, groupBy: "service", "filter.provider": "Datadog" }), { ce, custom: src([line("Datadog", 4), line("Snowflake", 9)]) });
    assert.equal(ceCalls.length, 0);
    assert.equal(r.source, "custom");
    assert.deepEqual(r.groups, [{ group: "Datadog svc", total: 4 }]);
    const aws = await queryCosts(q({ ...R, groupBy: "service", "filter.provider": "AWS" }), { ce, custom: src([line("Datadog", 4)]) });
    assert.deepEqual(aws.groups, [{ group: "AmazonEC2", total: 10 }]);
  });

  it("amortized metrics use EffectiveCost for custom lines", async () => {
    const r = await queryCosts(q({ ...R, groupBy: "provider", metric: "amortized" }), { ce, custom: src([line("Datadog", 4)]) });
    assert.deepEqual(r.groups, [{ group: "AWS", total: 8 }, { group: "Datadog", total: 2 }]);
  });

  it("leaves out custom rows in another currency, with a warning", async () => {
    const r = await queryCosts(q({ ...R, groupBy: "provider" }), { ce, custom: src([line("Datadog", 4), line("Atlas", 3, {}, "EUR")]) });
    assert.equal(r.total, 14);
    assert.ok(r.warnings.some((w) => /Atlas \(EUR 3\.00 in range\) is not included/.test(w)));
  });

  it("applies tag filters and virtual tags to custom lines with the same rules", async () => {
    const vt = parseVirtualTag({ key: "Team", defaultValue: "Unallocated", rules: [{ value: "Payments", conditions: [{ dim: "tag", tagKey: "team", op: "in", values: ["payments"] }] }] }, "t");
    const lines = [line("Datadog", 4, { tags: { team: "payments" } }), line("Datadog", 1, { tags: {} })];
    const r = await queryCosts({ ...q({ ...R, groupBy: "vtag", vtag: vt.id, "filter.provider": "Datadog" }), vtag: vt }, { ce, custom: src(lines) });
    assert.deepEqual(r.groups, [{ group: "Payments", total: 4 }, { group: "Unallocated", total: 1 }]);
  });

  it("with no AWS account connected, imported providers still answer; without them it is still a 409", async () => {
    const noCreds = { send: async () => { throw Object.assign(new Error("Could not load credentials from any providers"), { name: "CredentialsProviderError" }); } };
    const r = await queryCosts(q({ ...R, groupBy: "provider" }), { ce: noCreds, custom: src([line("Datadog", 4)]) });
    assert.deepEqual(r.groups, [{ group: "Datadog", total: 4 }]);
    assert.ok(r.warnings.some((w) => /showing imported custom providers only/.test(w)));
    await assert.rejects(queryCosts(q({ ...R }), { ce: noCreds, custom: src([]) }), (e: unknown) => e instanceof CostQueryError && e.status === 409);
  });

  it("demo fixtures answer provider queries as AWS", async () => {
    const r = await queryCosts(q({ ...R, groupBy: "provider" }), { demo: true });
    assert.deepEqual(r.groups.map((g) => g.group), ["AWS"]);
  });
});

describe("budgets with custom providers", () => {
  it("total, module and account budgets stay AWS-only; provider budgets pick providers", () => {
    assert.deepEqual(budgetQueries({ scope: { kind: "total", values: [] } }, NOW).include.filters, { provider: ["AWS"] });
    assert.deepEqual(budgetQueries({ scope: { kind: "account", values: ["123456789012"] } }, NOW).include.filters, { provider: ["AWS"], account: ["123456789012"] });
    assert.deepEqual(budgetQueries({ scope: { kind: "provider", values: ["Datadog"] } }, NOW).include.filters, { provider: ["Datadog"] });
    assert.deepEqual(budgetQueries({ scope: { kind: "service", values: ["APM"] } }, NOW).include.filters, { service: ["APM"] });
    assert.equal(validateBudget({ name: "Datadog", amount: 500, scope: { kind: "provider", values: ["Datadog"] } }, NOW).scope.kind, "provider");
  });
});

describe("custom providers module and API", () => {
  beforeEach(() => {
    freshStores();
  });

  it("is an active module with its own route space", () => {
    assert.ok(ACTIVE_MODULES.some((m) => m.id === "custom"));
    assert.equal(getModule("saas"), undefined, "the SaaS placeholder card is replaced");
  });

  it("RBAC: viewers read, editors create and import; dry runs store nothing; errors are 422 with lines; actions are audited", async () => {
    const { POST: create, GET: list } = await import("@/app/api/custom-providers/route");
    const { POST: imp, GET: history } = await import("@/app/api/custom-providers/[id]/imports/route");
    const { getPlatformStore } = await import("@/lib/platform/store");
    const viewer = await cookieFor("viewer");
    const editor = await cookieFor("editor");
    assert.equal((await create(req("/api/custom-providers", { method: "POST", cookie: viewer, body: DD }))).status, 403);
    const res = await create(req("/api/custom-providers", { method: "POST", cookie: editor, body: DD }));
    assert.equal(res.status, 200);
    const { provider } = (await res.json()) as { provider: { id: string } };
    const csv = (cookie: string, body: string, qs = "") =>
      new Request(`http://localhost/api/custom-providers/${provider.id}/imports${qs}`, { method: "POST", headers: { cookie, "content-type": "text/csv" }, body });

    assert.equal((await imp(csv(viewer, FOCUS))).status, 403);
    const dry = await imp(csv(editor, FOCUS, "?dryRun=1"));
    assert.equal(dry.status, 200);
    const dj = (await dry.json()) as { dryRun: boolean; changes: unknown[]; preview: { billed: number; lines?: unknown } };
    assert.equal(dj.dryRun, true);
    assert.equal(dj.preview.billed, 363.95);
    assert.equal(dj.preview.lines, undefined, "raw lines are not echoed back");
    assert.deepEqual(((await (await list(req("/api/custom-providers", { cookie: viewer }))).json()) as { providers: { months: object }[] }).providers[0]!.months, {});

    const bad = await imp(csv(editor, `${HEADER}\n01/10/2026,,1,,USD,A,,,,,\n`));
    assert.equal(bad.status, 422);
    assert.match(((await bad.json()) as { errors: string[] }).errors[0]!, /^Line 2:/);

    const ok = await imp(csv(editor, FOCUS));
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { import: { outcome: string } }).import.outcome, "applied");
    const h = (await (await history(req(`/api/custom-providers/${provider.id}/imports`, { cookie: viewer }))).json()) as { imports: unknown[] };
    assert.equal(h.imports.length, 1);
    const actions = (await getPlatformStore().listAudit({ limit: 20 })).map((e) => e.action);
    assert.ok(actions.includes("config.custom-providers") && actions.includes("custom.import"));

    assert.equal((await imp(new Request(`http://localhost/api/custom-providers/cp-nope0000/imports`, { method: "POST", headers: { cookie: editor, "content-type": "text/csv" }, body: FOCUS }))).status, 404);
    assert.equal((await imp(new Request(`http://localhost/api/custom-providers/BAD_ID/imports`, { method: "POST", headers: { cookie: editor, "content-type": "text/csv" }, body: FOCUS }))).status, 400);
  });
});
