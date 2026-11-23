import { strict as assert } from "node:assert";
import { beforeEach, describe, it } from "node:test";
import { cookieFor, freshStores, req, API_SECRET } from "@/lib/platform/__tests__/helpers";
import { fixtureScan } from "@/lib/store/__tests__/helpers";
import { GET as listKeys, POST as createKey } from "@/app/api/admin/api-keys/route";
import { DELETE as revokeKey } from "@/app/api/admin/api-keys/[id]/route";
import { GET as me } from "@/app/api/v1/me/route";
import { GET as opps } from "@/app/api/v1/opportunities/route";
import { GET as latest } from "@/app/api/v1/scans/latest/route";
import { GET as reportsGet, POST as reportsPost } from "@/app/api/v1/reports/route";
import { GET as reportGet, PUT as reportPut, DELETE as reportDelete } from "@/app/api/v1/reports/[id]/route";
import { GET as vtagsGet, POST as vtagsPost } from "@/app/api/v1/virtual-tags/route";
import { GET as vtagGet, PUT as vtagPut, DELETE as vtagDelete } from "@/app/api/v1/virtual-tags/[id]/route";
import { GET as budgetsGet, POST as budgetsPost } from "@/app/api/v1/budgets/route";
import { GET as budgetGet, PUT as budgetPut, DELETE as budgetDelete } from "@/app/api/v1/budgets/[id]/route";
import { GET as dashboardsGet, POST as dashboardsPost } from "@/app/api/v1/dashboards/route";
import { GET as dashboardGet, PUT as dashboardPut, DELETE as dashboardDelete } from "@/app/api/v1/dashboards/[id]/route";
import { GET as channelsGet, POST as channelsPost } from "@/app/api/v1/notification-channels/route";
import { GET as channelGet, PUT as channelPut, DELETE as channelDelete } from "@/app/api/v1/notification-channels/[id]/route";
import { GET as rulesGet, POST as rulesPost } from "@/app/api/v1/notification-rules/route";
import { GET as ruleGet, PUT as rulePut, DELETE as ruleDelete } from "@/app/api/v1/notification-rules/[id]/route";
import { GET as cpsGet, POST as cpsPost } from "@/app/api/v1/custom-providers/route";
import { GET as cpGet, PUT as cpPut, DELETE as cpDelete } from "@/app/api/v1/custom-providers/[id]/route";
import { GET as cpImportsGet, POST as cpImportPost, DELETE as cpImportDelete } from "@/app/api/v1/custom-providers/[id]/imports/route";
import { GET as umsGet, POST as umsPost } from "@/app/api/v1/unit-metrics/route";
import { GET as umGet, PUT as umPut, DELETE as umDelete } from "@/app/api/v1/unit-metrics/[id]/route";
import { GET as umPointsGet, POST as umPointsPost, DELETE as umPointsDelete } from "@/app/api/v1/unit-metrics/[id]/points/route";
import { POST as mcp } from "@/app/api/mcp/route";
import { mergeNotificationConfig } from "@/lib/notify/channels";
import { loadNotificationConfig } from "@/lib/notify/config";
import { GET as adminAudit } from "@/app/api/admin/audit/route";
import { authorizeRequest } from "@/lib/auth";
import { classifyPath } from "@/lib/auth/route-access";
import { getPlatformStore } from "@/lib/platform/store";
import { verifyApiKey } from "@/lib/public-api/keys";
import { getScanStore } from "@/lib/store";

async function newKey(scopes: string[], extra: Record<string, unknown> = {}) {
  const r = await createKey(req("/api/admin/api-keys", { method: "POST", cookie: await cookieFor("admin"), body: { name: "ci", scopes, ...extra } }));
  assert.equal(r.status, 200);
  return (await r.json()) as { key: string; record: { id: string; prefix: string } };
}
const rpc = (key: string, body: unknown, headers: Record<string, string> = {}) =>
  mcp(new Request("http://localhost/api/mcp", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", host: "localhost", ...headers }, body: JSON.stringify(body) }));

describe("public API keys", () => {
  beforeEach(() => {
    freshStores();
  });

  it("only admins manage keys; the key is shown once and only its hash is stored", async () => {
    for (const role of ["viewer", "editor"] as const) {
      const a = await authorizeRequest(req("/api/admin/api-keys", { method: "POST", cookie: await cookieFor(role), body: {} }));
      assert.equal(a.ok, false);
    }
    const { key, record } = await newKey(["scans:read"]);
    assert.match(key, /^slk_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
    assert.ok(key.startsWith(record.prefix));
    const raw = JSON.stringify(await getPlatformStore().getConfig("api-keys"));
    assert.ok(!raw.includes(key.slice(key.indexOf("_", 4) + 1)), "secret not stored");
    const listed = JSON.stringify(await (await listKeys(req("/api/admin/api-keys", { cookie: await cookieFor("admin") }))).json());
    assert.ok(!listed.includes("hash") && !listed.includes(key.slice(key.indexOf("_", 4) + 1)));
    const audit = JSON.stringify(await (await adminAudit(req("/api/admin/audit", { cookie: await cookieFor("admin") }))).json());
    assert.ok(audit.includes("config.api-keys") && !audit.includes(key.slice(key.indexOf("_", 4) + 1)));
  });

  it("validates names, known scopes and expiry", async () => {
    const c = await cookieFor("admin");
    for (const body of [{ name: "", scopes: ["scans:read"] }, { name: "x", scopes: [] }, { name: "x", scopes: ["scans:write"] }, { name: "x", scopes: ["reports:write"] }, { name: "x", scopes: ["scans:read"], expiresInDays: 0 }, { name: "x", scopes: ["scans:read"], expiresInDays: 400 }]) {
      // scans:write is unknown; reports:write is valid — only unknown scopes fail here for the reports:write case we check separately.
      if (JSON.stringify(body) === JSON.stringify({ name: "x", scopes: ["reports:write"] })) continue;
      assert.equal((await createKey(req("/api/admin/api-keys", { method: "POST", cookie: c, body }))).status, 400, JSON.stringify(body));
    }
    assert.equal((await createKey(req("/api/admin/api-keys", { method: "POST", cookie: c, body: { name: "writer", scopes: ["reports:write", "virtual-tags:write", "budgets:write", "dashboards:write", "notifications:write"] } }))).status, 200);
  });

  it("v1 routes skip the session gate but require a valid key; keys can't reach other APIs", async () => {
    assert.equal(classifyPath("/api/v1/opportunities"), "public");
    assert.equal(classifyPath("/api/mcp"), "public");
    assert.equal((await me(req("/api/v1/me"))).status, 401);
    assert.equal((await me(req("/api/v1/me", { bearer: "slk_0000000000000000_" + "a".repeat(43) }))).status, 401);
    assert.equal((await me(req("/api/v1/me", { bearer: API_SECRET }))).status, 401, "the admin secret is not an API key");
    assert.equal((await me(req("/api/v1/me", { cookie: await cookieFor("admin") }))).status, 401, "sessions don't work on the public API");
    const { key } = await newKey(["scans:read"]);
    const m = await me(req("/api/v1/me", { bearer: key }));
    assert.equal(m.status, 200);
    assert.deepEqual((await m.json()).key.scopes, ["scans:read"]);
    const a = await authorizeRequest(req("/api/scan/latest", { bearer: key }));
    assert.equal(a.ok, false, "a key is not a session or the API secret");
  });

  it("scopes are enforced and denials audited", async () => {
    const { key, record } = await newKey(["scans:read"]);
    assert.equal((await opps(req("/api/v1/opportunities", { bearer: key }))).status, 403);
    assert.equal((await budgetsGet(req("/api/v1/budgets", { bearer: key }))).status, 403);
    assert.equal((await reportsGet(req("/api/v1/reports", { bearer: key }))).status, 403);
    assert.equal((await latest(req("/api/v1/scans/latest", { bearer: key }))).status, 200);
    const denials = (await getPlatformStore().listAudit({ limit: 50 })).filter((e) => e.action === "auth.denied");
    assert.equal(denials.length, 3);
    assert.equal((denials[0]!.actor as { sub: string }).sub, `apikey:${record.id}`);
  });

  it("returns allowlisted fields only, sorted and filtered", async () => {
    await getScanStore().saveScan(await fixtureScan({ runId: "r1", startedAt: new Date().toISOString() }));
    const { key } = await newKey(["scans:read", "opportunities:read", "iac:read", "reports:read"]);
    const l = await (await latest(req("/api/v1/scans/latest", { bearer: key }))).json();
    assert.ok(l.scan && typeof l.scan.opportunityCount === "number");
    const o = await (await opps(req("/api/v1/opportunities?limit=2", { bearer: key }))).json();
    assert.ok(o.opportunities.length <= 2);
    for (const x of o.opportunities) assert.deepEqual(Object.keys(x).includes("evidence"), false);
    const savings = o.opportunities.map((x: { estimatedMonthlySaving: number }) => x.estimatedMonthlySaving);
    assert.deepEqual(savings, [...savings].sort((a: number, b: number) => b - a));
    assert.equal((await opps(req("/api/v1/opportunities?limit=0", { bearer: key }))).status, 400);
    assert.equal((await opps(req("/api/v1/opportunities?status=DROP%20TABLE", { bearer: key }))).status, 400);
  });

  it("revoked and expired keys stop working at once", async () => {
    const { key, record } = await newKey(["scans:read"]);
    assert.equal((await revokeKey(req(`/api/admin/api-keys/${record.id}`, { method: "DELETE", cookie: await cookieFor("admin") }))).status, 200);
    assert.equal((await me(req("/api/v1/me", { bearer: key }))).status, 401);
    const e = await newKey(["scans:read"], { expiresInDays: 1 });
    assert.ok(await verifyApiKey(e.key));
    const doc = (await getPlatformStore().getConfig<{ id: string; expiresAt?: string }[]>("api-keys"))!;
    doc.find((k) => k.id === e.record.id)!.expiresAt = new Date(Date.now() - 1000).toISOString();
    await getPlatformStore().putConfig("api-keys", doc);
    assert.equal(await verifyApiKey(e.key), null);
  });

  it("rate limits each key", async () => {
    const { key } = await newKey(["scans:read"]);
    let last = 0;
    for (let i = 0; i < 121; i++) last = (await me(req("/api/v1/me", { bearer: key }))).status;
    assert.equal(last, 429);
  });
});

describe("MCP server", () => {
  beforeEach(() => {
    freshStores();
  });

  it("initialize, list tools filtered by scope, call a tool", async () => {
    const { key } = await newKey(["scans:read", "reports:read"]);
    const init = await (await rpc(key, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } })).json();
    assert.equal(init.result.protocolVersion, "2025-06-18");
    assert.equal(init.result.serverInfo.name, "sightline");
    assert.equal((await rpc(key, { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
    const tools = await (await rpc(key, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
    assert.deepEqual(tools.result.tools.map((t: { name: string }) => t.name), ["get_latest_scan", "list_reports"]);
    assert.ok(tools.result.tools.every((t: { annotations: { readOnlyHint: boolean } }) => t.annotations.readOnlyHint));
    const writer = await newKey(["reports:write", "virtual-tags:read"]);
    const wtools = await (await rpc(writer.key, { jsonrpc: "2.0", id: 20, method: "tools/list" })).json();
    assert.deepEqual(wtools.result.tools.map((t: { name: string }) => t.name).sort(), ["create_report", "delete_report", "list_virtual_tags", "update_report"]);
    assert.equal(wtools.result.tools.find((t: { name: string }) => t.name === "create_report").annotations.readOnlyHint, false);
    assert.equal(wtools.result.tools.find((t: { name: string }) => t.name === "delete_report").annotations.destructiveHint, true);
    const call = await (await rpc(key, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_reports", arguments: {} } })).json();
    assert.deepEqual(call.result.structuredContent, { reports: [] });
    const denied = await (await rpc(key, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "list_opportunities", arguments: {} } })).json();
    assert.equal(denied.result.isError, true);
    const bad = await (await rpc(key, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "list_reports_x" } })).json();
    assert.equal(bad.error.code, -32602);
    assert.equal((await (await rpc(key, { jsonrpc: "2.0", id: 6, method: "resources/list" })).json()).error.code, -32601);
  });

  it("validates tool arguments, rejects batches, foreign origins and missing keys", async () => {
    const { key } = await newKey(["opportunities:read"]);
    const r = await (await rpc(key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_opportunities", arguments: { limit: 9999 } } })).json();
    assert.equal(r.result.isError, true);
    assert.equal((await rpc(key, [{ jsonrpc: "2.0", id: 1, method: "ping" }])).status, 400);
    assert.equal((await rpc(key, { jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://evil.test" })).status, 403);
    assert.equal((await rpc(key, { jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "http://localhost" })).status, 200);
    assert.equal((await rpc("nope", { jsonrpc: "2.0", id: 1, method: "ping" })).status, 401);
  });
});

describe("public write API", () => {
  beforeEach(() => {
    freshStores();
  });

  it("creates, updates and deletes reports with reports:write; channel IDs stay off reads", async () => {
    const { key: reader } = await newKey(["reports:read"]);
    const { key: writer } = await newKey(["reports:write"]);
    assert.equal((await reportsPost(req("/api/v1/reports", { method: "POST", bearer: reader, body: { name: "x", params: "groupBy=service", range: { kind: "last-days", days: 7 } } }))).status, 403);
    const created = await reportsPost(req("/api/v1/reports", { method: "POST", bearer: writer, body: { name: "EC2 spend", params: "groupBy=service", range: { kind: "last-days", days: 14 }, chart: "stacked", forecast: true } }));
    assert.equal(created.status, 201);
    const body = await created.json();
    assert.equal(body.report.name, "EC2 spend");
    assert.equal(body.report.forecast, true);
    assert.equal(body.report.schedule, undefined);
    const id = body.report.id as string;
    assert.equal((await reportGet(req(`/api/v1/reports/${id}`, { bearer: reader }))).status, 200);
    assert.equal((await reportPut(req(`/api/v1/reports/${id}`, { method: "PUT", bearer: reader, body: { name: "nope", params: "groupBy=service", range: { kind: "last-days", days: 7 } } }))).status, 403);
    const updated = await reportPut(req(`/api/v1/reports/${id}`, { method: "PUT", bearer: writer, body: { name: "EC2 spend (MTD)", params: "groupBy=service&filter.service=AmazonEC2", range: { kind: "month-to-date" }, folder: "AWS" } }));
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).report.folder, "AWS");
    const listed = await (await reportsGet(req("/api/v1/reports", { bearer: reader }))).json();
    assert.equal(listed.reports.length, 1);
    assert.equal(listed.reports[0].name, "EC2 spend (MTD)");
    assert.ok(!JSON.stringify(listed).includes("channelIds"));
    assert.equal((await reportDelete(req(`/api/v1/reports/${id}`, { method: "DELETE", bearer: writer }))).status, 200);
    assert.equal((await reportGet(req(`/api/v1/reports/${id}`, { bearer: reader }))).status, 404);
    assert.equal((await reportDelete(req(`/api/v1/reports/${id}`, { method: "DELETE", bearer: writer }))).status, 404);
    const audit = (await getPlatformStore().listAudit({ limit: 50 })).filter((e) => e.action === "config.reports");
    assert.ok(audit.some((e) => (e.details as { op?: string }).op === "create"));
    assert.ok(audit.some((e) => (e.details as { op?: string }).op === "delete"));
    assert.ok(audit.every((e) => (e.actor as { sub: string }).sub.startsWith("apikey:")));
  });

  it("rejects invalid report bodies and unknown ids", async () => {
    const { key } = await newKey(["reports:write", "reports:read"]);
    assert.equal((await reportsPost(req("/api/v1/reports", { method: "POST", bearer: key, body: { name: "", params: "groupBy=service", range: { kind: "last-days", days: 7 } } }))).status, 400);
    assert.equal((await reportGet(req("/api/v1/reports/not-a-real-id", { bearer: key }))).status, 404);
    assert.equal((await reportGet(req("/api/v1/reports/DROP%20TABLE", { bearer: key }))).status, 400);
  });

  it("CRUD for virtual tags with virtual-tags:write", async () => {
    const { key: reader } = await newKey(["virtual-tags:read"]);
    const { key: writer } = await newKey(["virtual-tags:write"]);
    const created = await vtagsPost(
      req("/api/v1/virtual-tags", {
        method: "POST",
        bearer: writer,
        body: {
          key: "Team",
          defaultValue: "(unallocated)",
          backfill: true,
          rules: [{ value: "payments", conditions: [{ dim: "account", op: "in", values: ["111122223333"] }] }],
        },
      })
    );
    assert.equal(created.status, 201);
    const vt = (await created.json()).virtualTag;
    assert.equal(vt.key, "Team");
    assert.equal(vt.rules.length, 1);
    assert.equal((await vtagsGet(req("/api/v1/virtual-tags", { bearer: reader }))).status, 200);
    assert.equal((await vtagGet(req(`/api/v1/virtual-tags/${vt.id}`, { bearer: reader }))).status, 200);
    const updated = await vtagPut(
      req(`/api/v1/virtual-tags/${vt.id}`, {
        method: "PUT",
        bearer: writer,
        body: {
          key: "Team",
          defaultValue: "(unallocated)",
          backfill: true,
          rules: [
            { value: "payments", conditions: [{ dim: "account", op: "in", values: ["111122223333"] }] },
            { value: "platform", conditions: [{ dim: "service", op: "glob", values: ["AmazonEC2*"] }] },
          ],
        },
      })
    );
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).virtualTag.rules.length, 2);
    assert.equal((await vtagDelete(req(`/api/v1/virtual-tags/${vt.id}`, { method: "DELETE", bearer: writer }))).status, 200);
    assert.equal((await vtagGet(req(`/api/v1/virtual-tags/${vt.id}`, { bearer: reader }))).status, 404);
  });

  it("MCP write tools create and delete a report", async () => {
    const { key } = await newKey(["reports:write", "reports:read"]);
    const created = await (await rpc(key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_report", arguments: { report: { name: "MCP", params: "groupBy=region", range: { kind: "last-month" } } } } })).json();
    assert.equal(created.result.isError, undefined);
    const id = created.result.structuredContent.report.id as string;
    const listed = await (await rpc(key, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_reports", arguments: {} } })).json();
    assert.equal(listed.result.structuredContent.reports.length, 1);
    const gone = await (await rpc(key, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "delete_report", arguments: { id } } })).json();
    assert.deepEqual(gone.result.structuredContent, { ok: true });
  });

  it("CRUD for budgets with budgets:write; config only (no evaluation)", async () => {
    const { key: reader } = await newKey(["budgets:read"]);
    const { key: writer } = await newKey(["budgets:write"]);
    assert.equal((await budgetsPost(req("/api/v1/budgets", { method: "POST", bearer: reader, body: { name: "x", amount: 100, scope: { kind: "total", values: [] } } }))).status, 403);
    const created = await budgetsPost(req("/api/v1/budgets", { method: "POST", bearer: writer, body: { name: "Whole AWS bill", amount: 400, alertPercent: 80, scope: { kind: "total", values: [] } } }));
    assert.equal(created.status, 201);
    const body = await created.json();
    assert.equal(body.budget.name, "Whole AWS bill");
    assert.equal(body.budget.amount, 400);
    assert.equal(body.budget.scope.kind, "total");
    assert.ok(!("evaluations" in body) && !("actual" in body.budget), "no live evaluation via API key");
    const id = body.budget.id as string;
    assert.match(id, /^[0-9a-f-]{36}$/);
    assert.equal((await budgetGet(req(`/api/v1/budgets/${id}`, { bearer: reader }))).status, 200);
    assert.equal((await budgetPut(req(`/api/v1/budgets/${id}`, { method: "PUT", bearer: reader, body: { name: "nope", amount: 1, scope: { kind: "total", values: [] } } }))).status, 403);
    const updated = await budgetPut(req(`/api/v1/budgets/${id}`, { method: "PUT", bearer: writer, body: { name: "Team ml", amount: 60, alertPercent: 75, scope: { kind: "tag", tagKey: "team", values: ["ml"] } } }));
    assert.equal(updated.status, 200);
    const ub = (await updated.json()).budget;
    assert.equal(ub.name, "Team ml");
    assert.equal(ub.amount, 60);
    assert.equal(ub.alertPercent, 75);
    assert.equal(ub.scope.tagKey, "team");
    assert.equal(ub.createdAt, body.budget.createdAt, "createdAt preserved on update");
    const listed = await (await budgetsGet(req("/api/v1/budgets", { bearer: reader }))).json();
    assert.equal(listed.budgets.length, 1);
    assert.equal(listed.budgets[0].name, "Team ml");
    assert.equal((await budgetDelete(req(`/api/v1/budgets/${id}`, { method: "DELETE", bearer: writer }))).status, 200);
    assert.equal((await budgetGet(req(`/api/v1/budgets/${id}`, { bearer: reader }))).status, 404);
    assert.equal((await budgetDelete(req(`/api/v1/budgets/${id}`, { method: "DELETE", bearer: writer }))).status, 404);
    const audit = (await getPlatformStore().listAudit({ limit: 50 })).filter((e) => e.action === "config.budgets");
    assert.ok(audit.some((e) => (e.details as { op?: string }).op === "create"));
    assert.ok(audit.some((e) => (e.details as { op?: string }).op === "update"));
    assert.ok(audit.some((e) => (e.details as { op?: string }).op === "delete"));
    assert.ok(audit.every((e) => (e.actor as { sub: string }).sub.startsWith("apikey:")));
  });

  it("rejects invalid budget bodies and unknown ids", async () => {
    const { key } = await newKey(["budgets:write", "budgets:read"]);
    assert.equal((await budgetsPost(req("/api/v1/budgets", { method: "POST", bearer: key, body: { name: "", amount: 100, scope: { kind: "total", values: [] } } }))).status, 400);
    assert.equal((await budgetsPost(req("/api/v1/budgets", { method: "POST", bearer: key, body: { name: "x", amount: -5, scope: { kind: "total", values: [] } } }))).status, 400);
    assert.equal((await budgetGet(req("/api/v1/budgets/00000000-0000-0000-0000-000000000000", { bearer: key }))).status, 404);
    assert.equal((await budgetGet(req("/api/v1/budgets/DROP%20TABLE", { bearer: key }))).status, 400);
  });

  it("MCP write tools create and delete a budget", async () => {
    const { key } = await newKey(["budgets:write", "budgets:read"]);
    const created = await (await rpc(key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_budget", arguments: { budget: { name: "MCP budget", amount: 50, scope: { kind: "module", values: ["llm"] } } } } })).json();
    assert.equal(created.result.isError, undefined);
    const id = created.result.structuredContent.budget.id as string;
    const listed = await (await rpc(key, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_budgets", arguments: {} } })).json();
    assert.equal(listed.result.structuredContent.budgets.length, 1);
    const gone = await (await rpc(key, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "delete_budget", arguments: { id } } })).json();
    assert.deepEqual(gone.result.structuredContent, { ok: true });
  });

  it("CRUD for dashboards with dashboards:write; widget refs validated; no share/PDF", async () => {
    const { key: reader } = await newKey(["dashboards:read", "reports:read"]);
    const { key: writer } = await newKey(["dashboards:write", "reports:write"]);
    // Seed a report so a report widget can reference it.
    const rep = await reportsPost(req("/api/v1/reports", { method: "POST", bearer: writer, body: { name: "Seed", params: "groupBy=service", range: { kind: "last-days", days: 7 } } }));
    assert.equal(rep.status, 201);
    const reportId = (await rep.json()).report.id as string;

    assert.equal((await dashboardsPost(req("/api/v1/dashboards", { method: "POST", bearer: reader, body: { name: "x", widgets: [] } }))).status, 403);
    const created = await dashboardsPost(req("/api/v1/dashboards", { method: "POST", bearer: writer, body: { name: "FinOps overview", widgets: [{ kind: "report", reportId }] } }));
    assert.equal(created.status, 201);
    const body = await created.json();
    assert.equal(body.dashboard.name, "FinOps overview");
    assert.equal(body.dashboard.widgets.length, 1);
    assert.equal(body.dashboard.widgets[0].kind, "report");
    assert.equal(body.dashboard.widgets[0].reportId, reportId);
    assert.ok(!("createdBy" in body.dashboard), "createdBy stripped from public shape");
    assert.ok(!JSON.stringify(body).includes("share"), "no share fields");
    const id = body.dashboard.id as string;
    assert.match(id, /^dash-[a-z0-9]+$/);

    assert.equal((await dashboardGet(req(`/api/v1/dashboards/${id}`, { bearer: reader }))).status, 200);
    assert.equal((await dashboardPut(req(`/api/v1/dashboards/${id}`, { method: "PUT", bearer: reader, body: { name: "nope", widgets: [] } }))).status, 403);

    const updated = await dashboardPut(req(`/api/v1/dashboards/${id}`, { method: "PUT", bearer: writer, body: { name: "FinOps overview (empty)", widgets: [] } }));
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).dashboard.widgets.length, 0);

    const listed = await (await dashboardsGet(req("/api/v1/dashboards", { bearer: reader }))).json();
    assert.equal(listed.dashboards.length, 1);
    assert.equal(listed.dashboards[0].name, "FinOps overview (empty)");

    assert.equal((await dashboardDelete(req(`/api/v1/dashboards/${id}`, { method: "DELETE", bearer: writer }))).status, 200);
    assert.equal((await dashboardGet(req(`/api/v1/dashboards/${id}`, { bearer: reader }))).status, 404);
    assert.equal((await dashboardDelete(req(`/api/v1/dashboards/${id}`, { method: "DELETE", bearer: writer }))).status, 404);

    const audit = (await getPlatformStore().listAudit({ limit: 50 })).filter((e) => e.action === "config.dashboards");
    assert.ok(audit.some((e) => (e.details as { op?: string }).op === "create"));
    assert.ok(audit.some((e) => (e.details as { op?: string }).op === "update"));
    assert.ok(audit.some((e) => (e.details as { op?: string }).op === "delete"));
    assert.ok(audit.every((e) => (e.actor as { sub: string }).sub.startsWith("apikey:")));
  });

  it("rejects invalid dashboard bodies, unknown widget refs and unknown ids", async () => {
    const { key } = await newKey(["dashboards:write", "dashboards:read"]);
    assert.equal((await dashboardsPost(req("/api/v1/dashboards", { method: "POST", bearer: key, body: { name: "", widgets: [] } }))).status, 400);
    assert.equal((await dashboardsPost(req("/api/v1/dashboards", { method: "POST", bearer: key, body: { name: "Bad widget", widgets: [{ kind: "report", reportId: "rep-missing" }] } }))).status, 400);
    assert.equal((await dashboardsPost(req("/api/v1/dashboards", { method: "POST", bearer: key, body: { name: "Bad kind", widgets: [{ kind: "pdf" }] } }))).status, 400);
    assert.equal((await dashboardGet(req("/api/v1/dashboards/dash-missing", { bearer: key }))).status, 404);
    assert.equal((await dashboardGet(req("/api/v1/dashboards/DROP%20TABLE", { bearer: key }))).status, 400);
  });

  it("MCP write tools create and delete a dashboard", async () => {
    const { key } = await newKey(["dashboards:write", "dashboards:read"]);
    const created = await (await rpc(key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_dashboard", arguments: { dashboard: { name: "MCP dash", widgets: [] } } } })).json();
    assert.equal(created.result.isError, undefined);
    const id = created.result.structuredContent.dashboard.id as string;
    const listed = await (await rpc(key, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_dashboards", arguments: {} } })).json();
    assert.equal(listed.result.structuredContent.dashboards.length, 1);
    const gone = await (await rpc(key, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "delete_dashboard", arguments: { id } } })).json();
    assert.deepEqual(gone.result.structuredContent, { ok: true });
  });

  const SLACK_URL = "https://hooks.slack.com/services/T000/B000/" + "x".repeat(24);
  const HOOK_SECRET = "hook-signing-secret-SECRET";
  async function seedChannels() {
    const cfg = await mergeNotificationConfig({
      channels: [
        { name: "FinOps Slack", kind: "slack", url: SLACK_URL },
        { name: "SIEM", kind: "webhook", url: "https://siem.example.com/hook", signingSecret: HOOK_SECRET },
      ],
      digest: { enabled: false, weekday: 1, channelIds: [] },
    });
    await getPlatformStore().putConfig("notifications", cfg);
    return cfg.channels.map((c) => c.id);
  }


  it("CRUD for notification channels with write-only secrets; never returns URLs or secrets", async () => {
    const { key: reader } = await newKey(["notifications:read"]);
    const { key: writer } = await newKey(["notifications:write"]);

    assert.equal((await channelsPost(req("/api/v1/notification-channels", { method: "POST", bearer: reader, body: { name: "x", kind: "slack", url: SLACK_URL } }))).status, 403);
    const created = await channelsPost(req("/api/v1/notification-channels", { method: "POST", bearer: writer, body: { id: "00000000-0000-4000-8000-00000000beef", name: "FinOps Slack", kind: "slack", url: SLACK_URL } }));
    assert.equal(created.status, 201);
    const ch = (await created.json()).channel;
    assert.notEqual(ch.id, "00000000-0000-4000-8000-00000000beef", "server assigns ids");
    assert.deepEqual(Object.keys(ch).sort(), ["enabled", "id", "kind", "name"]);
    assert.deepEqual(ch, { id: ch.id, name: "FinOps Slack", kind: "slack", enabled: true });
    assert.ok(!JSON.stringify(ch).includes("hooks.slack.com") && !JSON.stringify(ch).includes("url"));

    const got = await channelGet(req(`/api/v1/notification-channels/${ch.id}`, { bearer: reader }));
    assert.equal(got.status, 200);
    assert.deepEqual((await got.json()).channel, ch);

    // Omitted url on update keeps the sealed secret.
    const renamed = await channelPut(req(`/api/v1/notification-channels/${ch.id}`, { method: "PUT", bearer: writer, body: { name: "FinOps Slack 2", kind: "slack", enabled: false } }));
    assert.equal(renamed.status, 200);
    assert.deepEqual((await renamed.json()).channel, { id: ch.id, name: "FinOps Slack 2", kind: "slack", enabled: false });
    const stored = await loadNotificationConfig();
    const sealed = stored.channels.find((c) => c.id === ch.id)!;
    assert.match(sealed.url!, /^sl1:/);
    assert.ok(!JSON.stringify(stored).includes(SLACK_URL));

    const webhook = await channelsPost(req("/api/v1/notification-channels", { method: "POST", bearer: writer, body: { name: "SIEM", kind: "webhook", url: "https://siem.example.com/hook", signingSecret: HOOK_SECRET } }));
    assert.equal(webhook.status, 201);
    const wh = (await webhook.json()).channel;
    assert.deepEqual(Object.keys(wh).sort(), ["enabled", "id", "kind", "name"]);
    assert.ok(!JSON.stringify(wh).includes(HOOK_SECRET) && !JSON.stringify(wh).includes("siem.example.com"));

    const email = await channelsPost(req("/api/v1/notification-channels", { method: "POST", bearer: writer, body: { name: "Alerts", kind: "email", email: { transport: "smtp", from: "sightline@example.com", to: ["a@example.com"], smtp: { host: "smtp.example.com", port: 587, user: "u", password: "smtp-password-SECRET" } } } }));
    assert.equal(email.status, 201);
    const em = (await email.json()).channel;
    assert.equal(em.kind, "email");
    assert.deepEqual(em.email, { transport: "smtp", from: "sightline@example.com", to: ["a@example.com"], smtp: { host: "smtp.example.com", port: 587, secure: false, user: "u" } });
    assert.ok(!JSON.stringify(em).includes("smtp-password-SECRET") && !JSON.stringify(em).includes("password"));

    // Delete refused while a rule references the channel.
    await rulesPost(req("/api/v1/notification-rules", { method: "POST", bearer: writer, body: { event: "anomaly", channelIds: [ch.id] } }));
    assert.equal((await channelDelete(req(`/api/v1/notification-channels/${ch.id}`, { method: "DELETE", bearer: writer }))).status, 400);
    const rules = (await loadNotificationConfig()).rules;
    assert.equal((await ruleDelete(req(`/api/v1/notification-rules/${rules[0]!.id}`, { method: "DELETE", bearer: writer }))).status, 200);

    assert.equal((await channelDelete(req(`/api/v1/notification-channels/${ch.id}`, { method: "DELETE", bearer: writer }))).status, 200);
    assert.equal((await channelGet(req(`/api/v1/notification-channels/${ch.id}`, { bearer: reader }))).status, 404);
    assert.equal((await channelDelete(req(`/api/v1/notification-channels/${ch.id}`, { method: "DELETE", bearer: writer }))).status, 404);

    // Invalid bodies
    for (const body of [
      { name: "x", kind: "slack" },
      { name: "x", kind: "webhook", url: "https://siem.example.com/hook" },
      { name: "x", kind: "webhook", url: "https://siem.example.com/hook", signingSecret: "short" },
      { name: "x", kind: "email", email: { transport: "smtp", from: "bad", to: ["a@example.com"], smtp: { host: "smtp.example.com", port: 587 } } },
      { name: "", kind: "slack", url: SLACK_URL },
      [],
    ]) {
      assert.equal((await channelsPost(req("/api/v1/notification-channels", { method: "POST", bearer: writer, body }))).status, 400, JSON.stringify(body));
    }

    const audit = (await getPlatformStore().listAudit({ limit: 50 })).filter((e) => e.action === "config.notifications");
    assert.ok(audit.some((e) => (e.details as { op?: string; kind?: string }).op === "create" && (e.details as { kind?: string }).kind === "slack"));
    assert.ok(!JSON.stringify(audit).includes(HOOK_SECRET) && !JSON.stringify(audit).includes(SLACK_URL));
  });

  it("caps channels at 25", async () => {
    const { key } = await newKey(["notifications:write"]);
    for (let i = 0; i < 25; i++) {
      assert.equal((await channelsPost(req("/api/v1/notification-channels", { method: "POST", bearer: key, body: { name: `Ch ${i}`, kind: "slack", url: SLACK_URL } }))).status, 201);
    }
    assert.equal((await channelsPost(req("/api/v1/notification-channels", { method: "POST", bearer: key, body: { name: "overflow", kind: "slack", url: SLACK_URL } }))).status, 400);
  });

  it("lists channels without URLs or secrets; CRUD for notification rules with notifications:write", async () => {
    const [slack, siem] = await seedChannels();
    const { key: reader } = await newKey(["notifications:read"]);
    const { key: writer } = await newKey(["notifications:write"]);
    const { key: other } = await newKey(["budgets:read"]);

    assert.equal((await channelsGet(req("/api/v1/notification-channels", { bearer: other }))).status, 403);
    const ch = await channelsGet(req("/api/v1/notification-channels", { bearer: reader }));
    assert.equal(ch.status, 200);
    const chBody = await ch.json();
    assert.deepEqual(chBody.channels.map((c: { name: string }) => c.name), ["FinOps Slack", "SIEM"]);
    assert.deepEqual(Object.keys(chBody.channels[0]).sort(), ["enabled", "id", "kind", "name"]);
    const chRaw = JSON.stringify(chBody);
    assert.ok(!chRaw.includes("hooks.slack.com") && !chRaw.includes("siem.example.com") && !chRaw.includes(HOOK_SECRET) && !chRaw.includes("url") && !chRaw.includes("secret"), "no URLs / sealed values");

    assert.equal((await rulesPost(req("/api/v1/notification-rules", { method: "POST", bearer: reader, body: { event: "anomaly", channelIds: [slack] } }))).status, 403);
    const created = await rulesPost(req("/api/v1/notification-rules", { method: "POST", bearer: writer, body: { id: "00000000-0000-4000-8000-00000000beef", event: "anomaly", channelIds: [slack, slack], minAmount: 25, severities: ["high", "medium"] } }));
    assert.equal(created.status, 201);
    const rule = (await created.json()).rule;
    assert.notEqual(rule.id, "00000000-0000-4000-8000-00000000beef", "server assigns ids");
    assert.match(rule.id, /^[0-9a-f-]{36}$/);
    assert.deepEqual(rule, { id: rule.id, event: "anomaly", channelIds: [slack], minAmount: 25, severities: ["medium", "high"] });

    assert.equal((await ruleGet(req(`/api/v1/notification-rules/${rule.id}`, { bearer: reader }))).status, 200);
    assert.equal((await rulePut(req(`/api/v1/notification-rules/${rule.id}`, { method: "PUT", bearer: reader, body: { event: "budget.over", channelIds: [siem] } }))).status, 403);
    const updated = await rulePut(req(`/api/v1/notification-rules/${rule.id}`, { method: "PUT", bearer: writer, body: { event: "budget.over", channelIds: [slack, siem] } }));
    assert.equal(updated.status, 200);
    assert.deepEqual((await updated.json()).rule, { id: rule.id, event: "budget.over", channelIds: [slack, siem], minAmount: null, severities: [] });

    const listed = await (await rulesGet(req("/api/v1/notification-rules", { bearer: reader }))).json();
    assert.equal(listed.rules.length, 1);
    assert.equal(listed.rules[0].event, "budget.over");

    // Channels, secrets and digest are untouched by rule writes.
    const stored = await loadNotificationConfig();
    assert.equal(stored.channels.length, 2);
    assert.ok(!JSON.stringify(stored).includes(SLACK_URL) && !JSON.stringify(stored).includes(HOOK_SECRET), "URLs / secrets stay sealed");
    assert.equal(stored.rules.length, 1);

    assert.equal((await ruleDelete(req(`/api/v1/notification-rules/${rule.id}`, { method: "DELETE", bearer: writer }))).status, 200);
    assert.equal((await ruleGet(req(`/api/v1/notification-rules/${rule.id}`, { bearer: reader }))).status, 404);
    assert.equal((await ruleDelete(req(`/api/v1/notification-rules/${rule.id}`, { method: "DELETE", bearer: writer }))).status, 404);
    assert.equal((await loadNotificationConfig()).channels.length, 2, "delete keeps channels");

    const audit = (await getPlatformStore().listAudit({ limit: 50 })).filter((e) => e.action === "config.notifications");
    for (const op of ["create", "update", "delete"]) assert.ok(audit.some((e) => (e.details as { op?: string }).op === op), op);
    assert.ok(audit.every((e) => (e.actor as { sub: string }).sub.startsWith("apikey:")));
    assert.ok(!JSON.stringify(audit).includes(HOOK_SECRET));
  });

  it("rejects invalid rules strictly (unknown channels/events/severities) and unknown ids", async () => {
    const [slack] = await seedChannels();
    const { key } = await newKey(["notifications:write", "notifications:read"]);
    const bad = [
      { event: "anomaly", channelIds: ["00000000-0000-4000-8000-000000000000"] },
      { event: "anomaly", channelIds: [slack, "00000000-0000-4000-8000-000000000000"] },
      { event: "anomaly", channelIds: [] },
      { event: "anomaly", channelIds: slack },
      { event: "digest.weekly", channelIds: [slack] },
      { event: "test", channelIds: [slack] },
      { event: "nope", channelIds: [slack] },
      { event: "anomaly", channelIds: [slack], severities: ["critical"] },
      { event: "budget.over", channelIds: [slack], severities: ["high"] },
      { event: "anomaly", channelIds: [slack], minAmount: -1 },
      { event: "anomaly", channelIds: [slack], minAmount: "lots" },
      [],
    ];
    for (const body of bad) assert.equal((await rulesPost(req("/api/v1/notification-rules", { method: "POST", bearer: key, body }))).status, 400, JSON.stringify(body));
    assert.equal((await loadNotificationConfig()).rules.length, 0);
    assert.equal((await ruleGet(req("/api/v1/notification-rules/00000000-0000-4000-8000-000000000000", { bearer: key }))).status, 404);
    assert.equal((await rulePut(req("/api/v1/notification-rules/00000000-0000-4000-8000-000000000000", { method: "PUT", bearer: key, body: { event: "anomaly", channelIds: [slack] } }))).status, 404);
    assert.equal((await ruleGet(req("/api/v1/notification-rules/DROP%20TABLE", { bearer: key }))).status, 400);
  });

  it("caps rules at 50 and with no channels configured every create fails", async () => {
    const { key } = await newKey(["notifications:write"]);
    assert.equal((await rulesPost(req("/api/v1/notification-rules", { method: "POST", bearer: key, body: { event: "anomaly", channelIds: ["00000000-0000-4000-8000-000000000000"] } }))).status, 400);
    const [slack] = await seedChannels();
    for (let i = 0; i < 50; i++) assert.equal((await rulesPost(req("/api/v1/notification-rules", { method: "POST", bearer: key, body: { event: "opportunity.high-value", channelIds: [slack], minAmount: i } }))).status, 201);
    assert.equal((await rulesPost(req("/api/v1/notification-rules", { method: "POST", bearer: key, body: { event: "anomaly", channelIds: [slack] } }))).status, 400);
  });

  it("MCP: notification tools create/list/delete channels and rules; never exposes secrets", async () => {
    const { key } = await newKey(["notifications:write", "notifications:read"]);
    const made = await (await rpc(key, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_notification_channel", arguments: { channel: { name: "FinOps Slack", kind: "slack", url: SLACK_URL } } } })).json();
    assert.equal(made.result.isError, undefined);
    const channelId = made.result.structuredContent.channel.id as string;
    assert.ok(!JSON.stringify(made).includes("hooks.slack.com"));
    const chans = await (await rpc(key, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_notification_channels", arguments: {} } })).json();
    assert.equal(chans.result.structuredContent.channels.length, 1);
    const created = await (await rpc(key, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "create_notification_rule", arguments: { rule: { event: "iac.pr-merged", channelIds: [channelId] } } } })).json();
    assert.equal(created.result.isError, undefined);
    const id = created.result.structuredContent.rule.id as string;
    const listed = await (await rpc(key, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "list_notification_rules", arguments: {} } })).json();
    assert.equal(listed.result.structuredContent.rules.length, 1);
    const goneRule = await (await rpc(key, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "delete_notification_rule", arguments: { id } } })).json();
    assert.deepEqual(goneRule.result.structuredContent, { ok: true });
    const goneCh = await (await rpc(key, { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "delete_notification_channel", arguments: { id: channelId } } })).json();
    assert.deepEqual(goneCh.result.structuredContent, { ok: true });
    const { key: ro } = await newKey(["notifications:read"]);
    const tools = await (await rpc(ro, { jsonrpc: "2.0", id: 7, method: "tools/list" })).json();
    const names = tools.result.tools.map((t: { name: string }) => t.name);
    assert.ok(names.includes("list_notification_rules") && !names.includes("create_notification_rule") && !names.includes("create_notification_channel"));
  });
  const CP_HEADER = "ChargePeriodStart,ChargePeriodEnd,BilledCost,EffectiveCost,BillingCurrency,ServiceName,SubAccountId,RegionId,SkuId,ResourceId,Tags";
  const CP_FOCUS = `${CP_HEADER}
2026-10-01T00:00:00Z,2026-10-02T00:00:00Z,41.20,38.90,USD,Infrastructure Monitoring,org-main,us1,infra-hosts,,"{""team"":""platform""}"
2026-10-01T00:00:00Z,2026-10-02T00:00:00Z,12.75,12.75,USD,Log Management,org-main,us1,logs-gb,,
`;
  const csvReq = (id: string, bearer: string, body: string, qs = "", type = "text/csv") =>
    new Request(`http://localhost/api/v1/custom-providers/${id}/imports${qs}`, { method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": type }, body });

  it("CRUD for custom providers with custom-providers:write; same validation as the UI; audited", async () => {
    const { key: reader } = await newKey(["custom-providers:read"]);
    const { key: writer } = await newKey(["custom-providers:write"]);
    const { key: other } = await newKey(["budgets:read"]);
    assert.equal((await cpsGet(req("/api/v1/custom-providers", { bearer: other }))).status, 403);
    assert.equal((await cpsPost(req("/api/v1/custom-providers", { method: "POST", bearer: reader, body: { name: "Datadog", currency: "USD" } }))).status, 403);
    const created = await cpsPost(req("/api/v1/custom-providers", { method: "POST", bearer: writer, body: { name: "Datadog", currency: "usd", description: "Monthly FOCUS export" } }));
    assert.equal(created.status, 201);
    const body = await created.json();
    const id = body.provider.id as string;
    assert.match(id, /^cp-[a-z0-9]{8}$/);
    assert.equal(body.provider.currency, "USD");
    assert.equal(body.provider.description, "Monthly FOCUS export");
    assert.deepEqual(body.provider.months, {});
    assert.ok(!("createdBy" in body.provider), "creator identity not exposed");
    assert.equal((await cpGet(req(`/api/v1/custom-providers/${id}`, { bearer: reader }))).status, 200);
    assert.equal((await cpPut(req(`/api/v1/custom-providers/${id}`, { method: "PUT", bearer: reader, body: { name: "x" } }))).status, 403);
    const updated = await cpPut(req(`/api/v1/custom-providers/${id}`, { method: "PUT", bearer: writer, body: { name: "Datadog EU", currency: "EUR" } }));
    assert.equal(updated.status, 200);
    const up = (await updated.json()).provider;
    assert.equal(up.name, "Datadog EU");
    assert.equal(up.currency, "EUR");
    assert.equal(up.description, "Monthly FOCUS export", "omitted description kept");
    assert.equal(up.createdAt, body.provider.createdAt);
    const cleared = (await (await cpPut(req(`/api/v1/custom-providers/${id}`, { method: "PUT", bearer: writer, body: { description: "" } }))).json()).provider;
    assert.equal(cleared.description, null, "empty description clears it");
    // Same validation as the UI.
    for (const bad of [{ name: "" }, { name: "AWS" }, { name: "Datadog EU" }, { name: "Snowflake", currency: "dollars" }]) {
      assert.equal((await cpsPost(req("/api/v1/custom-providers", { method: "POST", bearer: writer, body: bad }))).status, 400, JSON.stringify(bad));
    }
    assert.equal((await cpsPost(req("/api/v1/custom-providers", { method: "POST", bearer: writer, body: [] }))).status, 400);
    const listed = await (await cpsGet(req("/api/v1/custom-providers", { bearer: reader }))).json();
    assert.equal(listed.providers.length, 1);
    assert.equal((await cpGet(req("/api/v1/custom-providers/cp-nope0000", { bearer: reader }))).status, 404);
    assert.equal((await cpGet(req("/api/v1/custom-providers/rep-other", { bearer: reader }))).status, 404);
    assert.equal((await cpGet(req("/api/v1/custom-providers/DROP%20TABLE", { bearer: reader }))).status, 400);
    assert.equal((await cpPut(req("/api/v1/custom-providers/cp-nope0000", { method: "PUT", bearer: writer, body: { name: "x" } }))).status, 404);
    assert.equal((await cpDelete(req(`/api/v1/custom-providers/${id}`, { method: "DELETE", bearer: reader }))).status, 403);
    const del = await cpDelete(req(`/api/v1/custom-providers/${id}`, { method: "DELETE", bearer: writer }));
    assert.equal(del.status, 200);
    assert.deepEqual(await del.json(), { ok: true, monthsCleared: 0 });
    assert.equal((await cpGet(req(`/api/v1/custom-providers/${id}`, { bearer: reader }))).status, 404);
    assert.equal((await cpDelete(req(`/api/v1/custom-providers/${id}`, { method: "DELETE", bearer: writer }))).status, 404);
    const audit = (await getPlatformStore().listAudit({ limit: 50 })).filter((e) => e.action === "config.custom-providers");
    for (const op of ["create", "update", "delete"]) assert.ok(audit.some((e) => (e.details as { op?: string }).op === op), op);
    assert.ok(audit.every((e) => (e.actor as { sub: string }).sub.startsWith("apikey:")));
  });

  it("caps custom providers at 20", async () => {
    const { key } = await newKey(["custom-providers:write"]);
    for (let i = 0; i < 20; i++) assert.equal((await cpsPost(req("/api/v1/custom-providers", { method: "POST", bearer: key, body: { name: `Vendor ${i}`, currency: "USD" } }))).status, 201);
    const over = await cpsPost(req("/api/v1/custom-providers", { method: "POST", bearer: key, body: { name: "Vendor 21", currency: "USD" } }));
    assert.equal(over.status, 400);
    assert.match((await over.json()).error, /At most 20/);
  });

  it("CSV imports: dry run, 422 with line numbers, apply, idempotent re-import, currency lock, clear month", async () => {
    const { key: reader } = await newKey(["custom-providers:read"]);
    const { key: writer } = await newKey(["custom-providers:write", "custom-providers:read"]);
    const id = (await (await cpsPost(req("/api/v1/custom-providers", { method: "POST", bearer: writer, body: { name: "Datadog", currency: "USD" } }))).json()).provider.id as string;
    assert.equal((await cpImportPost(csvReq(id, reader, CP_FOCUS))).status, 403);
    assert.equal((await cpImportPost(csvReq(id, writer, CP_FOCUS, "", "application/json"))).status, 415);
    assert.equal((await cpImportPost(csvReq(id, writer, ""))).status, 400);
    assert.equal((await cpImportPost(csvReq("cp-nope0000", writer, CP_FOCUS))).status, 404);
    const dry = await cpImportPost(csvReq(id, writer, CP_FOCUS, "?dryRun=1"));
    assert.equal(dry.status, 200);
    const dj = await dry.json();
    assert.equal(dj.dryRun, true);
    assert.equal(dj.preview.billed, 53.95);
    assert.equal(dj.preview.lines, undefined, "raw lines are not echoed back");
    assert.deepEqual((await (await cpGet(req(`/api/v1/custom-providers/${id}`, { bearer: reader }))).json()).provider.months, {}, "dry run stores nothing");
    const bad = await cpImportPost(csvReq(id, writer, `${CP_HEADER}\n01/10/2026,,1,,USD,A,,,,,\n`));
    assert.equal(bad.status, 422);
    const bj = await bad.json();
    assert.match(bj.errors[0], /^Line 2:/);
    const ok = await cpImportPost(csvReq(id, writer, CP_FOCUS));
    assert.equal(ok.status, 200);
    const oj = await ok.json();
    assert.equal(oj.import.outcome, "applied");
    assert.ok(!("by" in oj.import), "uploader identity not exposed");
    assert.equal((await (await cpImportPost(csvReq(id, writer, CP_FOCUS))).json()).import.outcome, "unchanged");
    const p = (await (await cpGet(req(`/api/v1/custom-providers/${id}`, { bearer: reader }))).json()).provider;
    assert.equal(p.months["2026-10"].billed, 53.95);
    // Currency is locked once data exists (store enforces it).
    const locked = await cpPut(req(`/api/v1/custom-providers/${id}`, { method: "PUT", bearer: writer, body: { currency: "GBP" } }));
    assert.equal(locked.status, 400);
    assert.match((await locked.json()).error, /Currency can't change/);
    const hist = await (await cpImportsGet(req(`/api/v1/custom-providers/${id}/imports`, { bearer: reader }))).json();
    assert.equal(hist.imports.length, 2);
    assert.ok(hist.imports.every((r: object) => !("by" in r)));
    assert.equal((await cpImportDelete(req(`/api/v1/custom-providers/${id}/imports?month=2026-10`, { method: "DELETE", bearer: reader }))).status, 403);
    assert.equal((await cpImportDelete(req(`/api/v1/custom-providers/${id}/imports?month=oct`, { method: "DELETE", bearer: writer }))).status, 400);
    assert.equal((await cpImportDelete(req(`/api/v1/custom-providers/${id}/imports?month=2026-10`, { method: "DELETE", bearer: writer }))).status, 200);
    assert.equal((await cpImportDelete(req(`/api/v1/custom-providers/${id}/imports?month=2026-10`, { method: "DELETE", bearer: writer }))).status, 404);
    assert.equal((await cpPut(req(`/api/v1/custom-providers/${id}`, { method: "PUT", bearer: writer, body: { currency: "GBP" } }))).status, 200, "currency editable again once months are cleared");
    const imports = (await getPlatformStore().listAudit({ limit: 50 })).filter((e) => e.action === "custom.import");
    assert.ok(imports.length >= 3 && imports.every((e) => (e.actor as { sub: string }).sub.startsWith("apikey:")));
  });

  it("MCP: custom provider tools create/update/import/clear/delete; scope-filtered", async () => {
    const { key } = await newKey(["custom-providers:write", "custom-providers:read"]);
    const call = async (n: number, name: string, args: Record<string, unknown>) => (await (await rpc(key, { jsonrpc: "2.0", id: n, method: "tools/call", params: { name, arguments: args } })).json()).result;
    const made = await call(1, "create_custom_provider", { provider: { name: "Snowflake", currency: "USD" } });
    assert.equal(made.isError, undefined);
    const id = made.structuredContent.provider.id as string;
    assert.equal((await call(2, "update_custom_provider", { id, provider: { description: "Credits" } })).structuredContent.provider.description, "Credits");
    const bad = await call(3, "import_custom_provider_csv", { id, csv: `${CP_HEADER}\n01/10/2026,,1,,USD,A,,,,,\n` });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /Line 2:/);
    const dry = await call(4, "import_custom_provider_csv", { id, csv: CP_FOCUS, dryRun: true });
    assert.equal(dry.structuredContent.dryRun, true);
    assert.equal((await call(5, "import_custom_provider_csv", { id, csv: CP_FOCUS })).structuredContent.import.outcome, "applied");
    assert.equal((await call(6, "list_custom_providers", {})).structuredContent.providers[0].months["2026-10"].billed, 53.95);
    assert.deepEqual((await call(7, "clear_custom_provider_month", { id, month: "2026-10" })).structuredContent, { ok: true });
    assert.deepEqual((await call(8, "delete_custom_provider", { id })).structuredContent, { ok: true, monthsCleared: 0 });
    const { key: ro } = await newKey(["custom-providers:read"]);
    const tools = (await (await rpc(ro, { jsonrpc: "2.0", id: 9, method: "tools/list" })).json()).result.tools as { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[];
    const names = tools.map((t) => t.name);
    assert.ok(names.includes("list_custom_providers") && !names.includes("create_custom_provider") && !names.includes("import_custom_provider_csv"));
    const all = (await (await rpc(key, { jsonrpc: "2.0", id: 10, method: "tools/list" })).json()).result.tools as { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[];
    const ann = Object.fromEntries(all.map((t) => [t.name, t.annotations]));
    assert.equal(ann.list_custom_providers!.readOnlyHint, true);
    assert.equal(ann.create_custom_provider!.readOnlyHint, false);
    assert.equal(ann.create_custom_provider!.destructiveHint, false);
    for (const n of ["delete_custom_provider", "import_custom_provider_csv", "clear_custom_provider_month"]) assert.equal(ann[n]!.destructiveHint, true, n);
  });

  const UM_CW = { name: "ALB requests", unit: "request", source: "cloudwatch", cloudwatch: { region: "eu-west-2", namespace: "AWS/ApplicationELB", metricName: "RequestCount", stat: "Sum", dimensions: [{ name: "LoadBalancer", value: "app/web/1" }] }, scope: { filters: { service: ["Elastic Load Balancing"] } } };
  const pointsReq = (id: string, bearer: string, body: string, qs = "", type = "application/json") =>
    new Request(`http://localhost/api/v1/unit-metrics/${id}/points${qs}`, { method: "POST", headers: { authorization: `Bearer ${bearer}`, "content-type": type }, body });

  it("CRUD for unit metrics with unit-metrics:write; same validation as the UI; no identity; audited", async () => {
    const { key: reader } = await newKey(["unit-metrics:read"]);
    const { key: writer } = await newKey(["unit-metrics:write"]);
    const { key: other } = await newKey(["dashboards:read"]);
    assert.equal((await umsGet(req("/api/v1/unit-metrics", { bearer: other }))).status, 403);
    assert.equal((await umsPost(req("/api/v1/unit-metrics", { method: "POST", bearer: reader, body: UM_CW }))).status, 403);
    const created = await umsPost(req("/api/v1/unit-metrics", { method: "POST", bearer: writer, body: { ...UM_CW, id: "um-chosen00" } }));
    assert.equal(created.status, 201);
    const m = (await created.json()).metric;
    assert.match(m.id, /^um-[a-z0-9]+$/);
    assert.notEqual(m.id, "um-chosen00", "ids are server-assigned");
    assert.deepEqual(m.cloudwatch, UM_CW.cloudwatch);
    assert.deepEqual(m.scope, { filters: { service: ["Elastic Load Balancing"] }, tagKey: null, vtagId: null });
    assert.deepEqual(m.points, { count: 0, firstDate: null, lastDate: null });
    assert.ok(!("updatedBy" in m), "editor identity not exposed");
    assert.equal((await umGet(req(`/api/v1/unit-metrics/${m.id}`, { bearer: reader }))).status, 200);
    assert.equal((await umPut(req(`/api/v1/unit-metrics/${m.id}`, { method: "PUT", bearer: reader, body: UM_CW }))).status, 403);
    // PUT is a full replace: switching to an API-fed metric drops the CloudWatch source.
    const up = await umPut(req(`/api/v1/unit-metrics/${m.id}`, { method: "PUT", bearer: writer, body: { name: "Orders", unit: "order", source: "api", scope: { filters: { tag: ["shop"] }, tagKey: "app" } } }));
    assert.equal(up.status, 200);
    const u = (await up.json()).metric;
    assert.equal(u.id, m.id);
    assert.equal(u.cloudwatch, null);
    assert.deepEqual(u.scope, { filters: { tag: ["shop"] }, tagKey: "app", vtagId: null });
    for (const bad of [
      { ...UM_CW, name: "" },
      { ...UM_CW, name: "x".repeat(101) },
      { ...UM_CW, unit: "u".repeat(41) },
      { ...UM_CW, source: "sql" },
      { ...UM_CW, cloudwatch: { ...UM_CW.cloudwatch, region: "mars" } },
      { ...UM_CW, scope: { filters: { colour: ["red"] } } },
      { ...UM_CW, scope: { filters: { tag: ["x"] } } },
      { ...UM_CW, scope: { filters: { vtag: ["Platform"] }, vtagId: "vt-missing0" } },
    ]) {
      assert.equal((await umsPost(req("/api/v1/unit-metrics", { method: "POST", bearer: writer, body: bad }))).status, 400, JSON.stringify(bad));
    }
    assert.equal((await umsPost(req("/api/v1/unit-metrics", { method: "POST", bearer: writer, body: [] }))).status, 400);
    assert.equal((await umGet(req("/api/v1/unit-metrics/um-nope0000", { bearer: reader }))).status, 404);
    assert.equal((await umGet(req("/api/v1/unit-metrics/DROP%20TABLE", { bearer: reader }))).status, 400);
    assert.equal((await umPut(req("/api/v1/unit-metrics/um-nope0000", { method: "PUT", bearer: writer, body: UM_CW }))).status, 404);
    const listed = await (await umsGet(req("/api/v1/unit-metrics", { bearer: reader }))).json();
    assert.equal(listed.metrics.length, 1);
    assert.equal((await umDelete(req(`/api/v1/unit-metrics/${m.id}`, { method: "DELETE", bearer: reader }))).status, 403);
    assert.equal((await umDelete(req(`/api/v1/unit-metrics/${m.id}`, { method: "DELETE", bearer: writer }))).status, 200);
    assert.equal((await umGet(req(`/api/v1/unit-metrics/${m.id}`, { bearer: reader }))).status, 404);
    assert.equal((await umDelete(req(`/api/v1/unit-metrics/${m.id}`, { method: "DELETE", bearer: writer }))).status, 404);
    const audit = (await getPlatformStore().listAudit({ limit: 50 })).filter((e) => e.action === "config.unit-metrics");
    for (const op of ["create", "update", "delete"]) assert.ok(audit.some((e) => (e.details as { op?: string }).op === op), op);
    assert.ok(audit.every((e) => (e.actor as { sub: string }).sub.startsWith("apikey:")));
  });

  it("unit metric virtual-tag scope must reference an existing virtual tag", async () => {
    const { key } = await newKey(["unit-metrics:write", "virtual-tags:write"]);
    const vt = (await (await vtagsPost(req("/api/v1/virtual-tags", { method: "POST", bearer: key, body: { key: "Team", defaultValue: "(unallocated)", rules: [{ value: "Web", conditions: [{ dim: "service", op: "in", values: ["AmazonEC2"] }] }] } }))).json()).virtualTag;
    const ok = await umsPost(req("/api/v1/unit-metrics", { method: "POST", bearer: key, body: { name: "Web orders", unit: "order", source: "csv", scope: { filters: { vtag: ["Web"] }, vtagId: vt.id } } }));
    assert.equal(ok.status, 201);
    const m = (await ok.json()).metric;
    assert.equal(m.scope.vtagId, vt.id);
    // The virtual tag can't be deleted while a unit metric's cost scope uses it.
    const refused = await vtagDelete(req(`/api/v1/virtual-tags/${vt.id}`, { method: "DELETE", bearer: key }));
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).error, /unit metric "Web orders"/);
  });

  it("deleting a unit metric removes its points and its dashboard widgets", async () => {
    const { key } = await newKey(["unit-metrics:write", "unit-metrics:read", "dashboards:write", "dashboards:read"]);
    const m = (await (await umsPost(req("/api/v1/unit-metrics", { method: "POST", bearer: key, body: { name: "Orders", unit: "order", source: "api" } }))).json()).metric;
    assert.equal((await umPointsPost(pointsReq(m.id, key, JSON.stringify({ points: [{ date: "2026-10-01", value: 5 }] })))).status, 200);
    const d = (await (await dashboardsPost(req("/api/v1/dashboards", { method: "POST", bearer: key, body: { name: "Unit economics", widgets: [{ kind: "unit-cost", metricId: m.id }] } }))).json()).dashboard;
    assert.equal(d.widgets.length, 1);
    assert.equal((await umDelete(req(`/api/v1/unit-metrics/${m.id}`, { method: "DELETE", bearer: key }))).status, 200);
    const after = (await (await dashboardGet(req(`/api/v1/dashboards/${d.id}`, { bearer: key }))).json()).dashboard;
    assert.deepEqual(after.widgets, [], "no widget left pointing at a deleted metric");
    assert.deepEqual(await getPlatformStore().getConfig(`unit-points-${m.id}`), {});
  });

  it("caps unit metrics at 50", async () => {
    const { key } = await newKey(["unit-metrics:write"]);
    for (let i = 0; i < 50; i++) assert.equal((await umsPost(req("/api/v1/unit-metrics", { method: "POST", bearer: key, body: { name: `M${i}`, unit: "unit", source: "api" } }))).status, 201);
    const over = await umsPost(req("/api/v1/unit-metrics", { method: "POST", bearer: key, body: { name: "M51", unit: "unit", source: "api" } }));
    assert.equal(over.status, 400);
    assert.match((await over.json()).error, /At most 50/);
  });

  it("unit metric points: JSON and CSV ingest, merge/replace, read, clear; never calls AWS", async () => {
    const { key: reader } = await newKey(["unit-metrics:read"]);
    const { key: writer } = await newKey(["unit-metrics:write", "unit-metrics:read"]);
    const id = (await (await umsPost(req("/api/v1/unit-metrics", { method: "POST", bearer: writer, body: { name: "Orders", unit: "order", source: "api" } }))).json()).metric.id as string;
    const json = JSON.stringify({ points: [{ date: "2026-10-02", value: 7 }, { date: "2026-10-01", value: 5 }] });
    assert.equal((await umPointsPost(pointsReq(id, reader, json))).status, 403);
    assert.equal((await umPointsPost(pointsReq("um-nope0000", writer, json))).status, 404);
    assert.equal((await umPointsPost(pointsReq(id, writer, json, "?mode=upsert"))).status, 400);
    assert.equal((await umPointsPost(pointsReq(id, writer, "<xml/>", "", "application/xml"))).status, 415);
    assert.equal((await umPointsPost(pointsReq(id, writer, "{"))).status, 400);
    const bad = await umPointsPost(pointsReq(id, writer, JSON.stringify({ points: [{ date: "2026-02-30", value: 1 }] })));
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /Point 1/);
    assert.equal((await umPointsPost(pointsReq(id, writer, "x".repeat(1_000_001), "", "text/csv"))).status, 413);
    const ok = await umPointsPost(pointsReq(id, writer, json));
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { received: 2, stored: 2 });
    const csv = await umPointsPost(pointsReq(id, writer, "date,orders\n2026-10-02,9\n2026-10-03,\"1,200\"\n", "?mode=merge", "text/csv"));
    assert.deepEqual(await csv.json(), { received: 2, stored: 3 });
    const read = await (await umPointsGet(req(`/api/v1/unit-metrics/${id}/points`, { bearer: reader }))).json();
    assert.deepEqual(read.points, [{ date: "2026-10-01", value: 5 }, { date: "2026-10-02", value: 9 }, { date: "2026-10-03", value: 1200 }]);
    const meta = (await (await umGet(req(`/api/v1/unit-metrics/${id}`, { bearer: reader }))).json()).metric;
    assert.deepEqual(meta.points, { count: 3, firstDate: "2026-10-01", lastDate: "2026-10-03" });
    assert.deepEqual(await (await umPointsPost(pointsReq(id, writer, JSON.stringify({ points: [{ date: "2026-11-01", value: 1 }] }), "?mode=replace"))).json(), { received: 1, stored: 1 });
    assert.equal((await umPointsDelete(req(`/api/v1/unit-metrics/${id}/points`, { method: "DELETE", bearer: reader }))).status, 403);
    assert.equal((await umPointsDelete(req(`/api/v1/unit-metrics/${id}/points`, { method: "DELETE", bearer: writer }))).status, 200);
    assert.deepEqual((await (await umPointsGet(req(`/api/v1/unit-metrics/${id}/points`, { bearer: reader }))).json()).points, []);
    const audit = (await getPlatformStore().listAudit({ limit: 50 })).filter((e) => e.action === "unit.points");
    assert.ok(audit.length >= 4 && audit.every((e) => (e.actor as { sub: string }).sub.startsWith("apikey:")));
  });

  it("MCP: unit metric tools create/update/points/clear/delete; scope-filtered and annotated", async () => {
    const { key } = await newKey(["unit-metrics:write", "unit-metrics:read"]);
    const call = async (n: number, name: string, args: Record<string, unknown>) => (await (await rpc(key, { jsonrpc: "2.0", id: n, method: "tools/call", params: { name, arguments: args } })).json()).result;
    const made = await call(1, "create_unit_metric", { metric: { name: "Orders", unit: "order", source: "api" } });
    assert.equal(made.isError, undefined);
    const id = made.structuredContent.metric.id as string;
    assert.equal((await call(2, "update_unit_metric", { id, metric: { name: "Checkouts", unit: "checkout", source: "csv" } })).structuredContent.metric.name, "Checkouts");
    const bad = await call(3, "put_unit_metric_points", { id, points: [{ date: "nope", value: 1 }] });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /Point 1/);
    assert.deepEqual((await call(4, "put_unit_metric_points", { id, points: [{ date: "2026-10-01", value: 3 }] })).structuredContent, { received: 1, stored: 1 });
    assert.equal((await call(5, "put_unit_metric_points", { id, points: [{ date: "2026-10-01", value: 3 }], mode: "upsert" })).isError, true);
    assert.deepEqual((await call(6, "get_unit_metric_points", { id })).structuredContent.points, [{ date: "2026-10-01", value: 3 }]);
    assert.equal((await call(7, "list_unit_metrics", {})).structuredContent.metrics[0].points.count, 1);
    assert.deepEqual((await call(8, "clear_unit_metric_points", { id })).structuredContent, { ok: true });
    assert.deepEqual((await call(9, "delete_unit_metric", { id })).structuredContent, { ok: true });
    const { key: ro } = await newKey(["unit-metrics:read"]);
    const names = ((await (await rpc(ro, { jsonrpc: "2.0", id: 10, method: "tools/list" })).json()).result.tools as { name: string }[]).map((t) => t.name);
    assert.ok(names.includes("list_unit_metrics") && names.includes("get_unit_metric_points") && !names.includes("create_unit_metric") && !names.includes("put_unit_metric_points"));
    assert.ok(!names.some((n) => /sync/.test(n)), "no CloudWatch sync via API keys (would call AWS)");
    const all = (await (await rpc(key, { jsonrpc: "2.0", id: 11, method: "tools/list" })).json()).result.tools as { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[];
    const ann = Object.fromEntries(all.map((t) => [t.name, t.annotations]));
    assert.equal(ann.list_unit_metrics!.readOnlyHint, true);
    assert.equal(ann.get_unit_metric_points!.readOnlyHint, true);
    assert.equal(ann.create_unit_metric!.destructiveHint, false);
    for (const n of ["delete_unit_metric", "put_unit_metric_points", "clear_unit_metric_points"]) assert.equal(ann[n]!.destructiveHint, true, n);
  });
});

describe("public API: AI spend dimensions", () => {
  beforeEach(() => {
    freshStores();
  });

  it("reports, virtual tags, budgets and unit metrics accept AI dimensions with their own write scopes (no llm-usage scope needed, no AI data returned)", async () => {
    const { key: writer } = await newKey(["reports:write", "virtual-tags:write", "budgets:write", "unit-metrics:write"]);
    const { key: llmOnly } = await newKey(["llm-usage:read"]);
    const rep = { name: "AI by team", params: "groupBy=ai_team&groupBy2=ai_model&filter.provider=OpenAI&filter.ai_source=OpenTelemetry", range: { kind: "last-days", days: 30 } };
    assert.equal((await reportsPost(req("/api/v1/reports", { method: "POST", bearer: llmOnly, body: rep }))).status, 403, "llm-usage:read does not grant config writes");
    const r = await reportsPost(req("/api/v1/reports", { method: "POST", bearer: writer, body: rep }));
    assert.equal(r.status, 201);
    assert.equal((await r.json()).report.params, rep.params);
    assert.equal((await reportsPost(req("/api/v1/reports", { method: "POST", bearer: writer, body: { ...rep, params: "groupBy=ai_secret" } }))).status, 400);

    const vt = { key: "AI team", defaultValue: "Shared", rules: [{ value: "Payments", conditions: [{ dim: "ai_team", op: "in", values: ["payments"] }, { dim: "ai_model", op: "in", values: ["claude-sonnet-4.5"] }] }, { value: "Vendors", conditions: [{ dim: "provider", op: "in", values: ["OpenAI", "Anthropic"] }] }] };
    const v = await vtagsPost(req("/api/v1/virtual-tags", { method: "POST", bearer: writer, body: vt }));
    assert.equal(v.status, 201);
    const vbody = await v.json();
    assert.deepEqual(vbody.virtualTag.rules[0].conditions[1].values, ["claude-sonnet-4.5"], "stored exactly as sent (Terraform round-trip)");

    for (const scope of [{ kind: "ai", values: [] }, { kind: "ai_team", values: ["payments"] }, { kind: "ai_model", values: ["gpt-4.1"] }, { kind: "ai_developer", values: ["ada@example.com"] }, { kind: "ai_app", values: ["checkout"] }, { kind: "ai_source", values: ["Cursor"] }, { kind: "provider", values: ["OpenAI"] }]) {
      const b = await budgetsPost(req("/api/v1/budgets", { method: "POST", bearer: writer, body: { name: `AI ${scope.kind}`, amount: 500, scope } }));
      assert.equal(b.status, 201, JSON.stringify(scope));
      assert.deepEqual((await b.json()).budget.scope, scope);
    }
    assert.equal((await budgetsPost(req("/api/v1/budgets", { method: "POST", bearer: writer, body: { name: "x", amount: 5, scope: { kind: "ai_team", values: [] } } }))).status, 400);

    const um = await umsPost(req("/api/v1/unit-metrics", { method: "POST", bearer: writer, body: { name: "AI cost per ticket", unit: "ticket", source: "api", scope: { filters: { ai_app: ["helpdesk"], provider: ["Anthropic"] } } } }));
    assert.equal(um.status, 201);

    const tools = await (await rpc(writer, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json();
    const desc = (n: string) => (tools.result.tools as { name: string; description: string }[]).find((t) => t.name === n)?.description ?? "";
    assert.match(desc("create_budget"), /ai_team/);
    assert.match(desc("create_virtual_tag"), /ai_model/);
    assert.match(desc("create_report"), /ai_team/);
  });
});
