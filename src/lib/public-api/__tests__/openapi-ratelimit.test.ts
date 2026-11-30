import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { openApiDocument, V1_OPERATIONS } from "@/lib/public-api/openapi";
import { API_POLICY } from "@/lib/auth/rbac";
import { FilePlatformStore, PgPlatformStore } from "@/lib/platform/store";
import { rateLimited } from "@/lib/public-api/keys";
import { GET } from "@/app/api/v1/openapi.json/route";
import { hasEe } from "@/lib/plugins/ee";

function routes(dir: string, base = "/api/v1"): string[] {
  const out: string[] = [];
  for (const n of readdirSync(dir)) {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) out.push(...routes(p, `${base}/${n}`));
    else if (n === "route.ts") out.push(base);
  }
  return out;
}

describe("OpenAPI document", () => {
  it("covers exactly the key-protected v1 routes", () => {
    const files = routes(path.join(process.cwd(), "src/app/api/v1")).filter((r) => r !== "/api/v1/openapi.json").sort();
    assert.deepEqual([...new Set(V1_OPERATIONS.map((o) => o.path))].sort(), files);
    for (const f of files) {
      const methods = Object.entries(API_POLICY[f] ?? {});
      assert.ok(methods.length > 0, f);
      for (const [m, need] of methods) assert.equal(need, "api-key", `${m} ${f}`);
      for (const o of V1_OPERATIONS.filter((op) => op.path === f)) assert.equal(API_POLICY[f]?.[o.method.toUpperCase() as "GET"], "api-key", `${o.method} ${f}`);
    }
    assert.equal(API_POLICY["/api/v1/openapi.json"]?.GET, "public");
    assert.ok(API_POLICY["/api/v1/reports"]?.POST === "api-key");
    assert.ok(API_POLICY["/api/v1/reports/[id]"]?.PUT === "api-key");
    assert.ok(API_POLICY["/api/v1/virtual-tags/[id]"]?.DELETE === "api-key");
    assert.ok(API_POLICY["/api/v1/budgets"]?.POST === "api-key");
    assert.ok(API_POLICY["/api/v1/budgets/[id]"]?.PUT === "api-key");
    assert.ok(API_POLICY["/api/v1/dashboards"]?.POST === "api-key");
    assert.ok(API_POLICY["/api/v1/dashboards/[id]"]?.DELETE === "api-key");
    assert.ok(API_POLICY["/api/v1/notification-channels"]?.GET === "api-key");
    assert.ok(API_POLICY["/api/v1/notification-channels"]?.POST === "api-key");
    assert.ok(API_POLICY["/api/v1/notification-channels/[id]"]?.PUT === "api-key");
    assert.ok(API_POLICY["/api/v1/notification-channels/[id]"]?.DELETE === "api-key");
    assert.ok(API_POLICY["/api/v1/notification-rules"]?.POST === "api-key");
    assert.ok(API_POLICY["/api/v1/notification-rules/[id]"]?.DELETE === "api-key");
    assert.ok(API_POLICY["/api/v1/custom-providers"]?.POST === "api-key");
    assert.ok(API_POLICY["/api/v1/custom-providers/[id]"]?.PUT === "api-key");
    assert.ok(API_POLICY["/api/v1/custom-providers/[id]/imports"]?.POST === "api-key");
    assert.ok(API_POLICY["/api/v1/custom-providers/[id]/imports"]?.DELETE === "api-key");
    assert.ok(API_POLICY["/api/v1/unit-metrics"]?.POST === "api-key");
    assert.ok(API_POLICY["/api/v1/unit-metrics/[id]"]?.PUT === "api-key");
    assert.ok(API_POLICY["/api/v1/unit-metrics/[id]"]?.DELETE === "api-key");
    assert.ok(API_POLICY["/api/v1/unit-metrics/[id]/points"]?.POST === "api-key");
    assert.ok(API_POLICY["/api/v1/unit-metrics/[id]/points"]?.DELETE === "api-key");
  });
  it("is valid-looking 3.1 with scopes and 429s", async () => {
    const res = await GET(new Request("https://sl.example/api/v1/openapi.json"));
    const doc = await res.json();
    assert.equal(doc.openapi, "3.1.0");
    assert.equal(doc.servers[0].url, "https://sl.example");
    assert.equal(doc.paths["/api/v1/opportunities"].get["x-required-scope"], "opportunities:read");
    assert.ok(doc.paths["/api/v1/reports"].get.responses["429"]);
    // Enterprise operations appear only in builds that include ee/ (marked), never in Community builds.
    if (await hasEe()) assert.equal(doc.paths["/api/v1/iac/changes"].get["x-sightline-edition"], "enterprise");
    else assert.equal(doc.paths["/api/v1/iac/changes"], undefined);
    assert.equal(doc.paths["/api/v1/reports"].post["x-required-scope"], "reports:write");
    assert.equal(doc.paths["/api/v1/virtual-tags/{id}"].delete["x-required-scope"], "virtual-tags:write");
    assert.equal(doc.paths["/api/v1/budgets"].post["x-required-scope"], "budgets:write");
    assert.equal(doc.paths["/api/v1/budgets/{id}"].delete["x-required-scope"], "budgets:write");
    assert.equal(doc.paths["/api/v1/dashboards"].post["x-required-scope"], "dashboards:write");
    assert.equal(doc.paths["/api/v1/dashboards/{id}"].delete["x-required-scope"], "dashboards:write");
    assert.equal(doc.paths["/api/v1/notification-channels"].get["x-required-scope"], "notifications:read");
    assert.equal(doc.paths["/api/v1/notification-channels"].post["x-required-scope"], "notifications:write");
    assert.equal(doc.paths["/api/v1/notification-channels/{id}"].put["x-required-scope"], "notifications:write");
    assert.equal(doc.paths["/api/v1/notification-channels/{id}"].delete["x-required-scope"], "notifications:write");
    assert.equal(doc.paths["/api/v1/notification-rules"].post["x-required-scope"], "notifications:write");
    assert.equal(doc.paths["/api/v1/notification-rules/{id}"].put["x-required-scope"], "notifications:write");
    assert.equal(doc.paths["/api/v1/custom-providers"].get["x-required-scope"], "custom-providers:read");
    assert.equal(doc.paths["/api/v1/custom-providers"].post["x-required-scope"], "custom-providers:write");
    assert.equal(doc.paths["/api/v1/custom-providers/{id}"].delete["x-required-scope"], "custom-providers:write");
    const imp = doc.paths["/api/v1/custom-providers/{id}/imports"].post;
    assert.equal(imp["x-required-scope"], "custom-providers:write");
    assert.ok(imp.requestBody.content["text/csv"], "CSV body");
    assert.ok(imp.responses["422"]);
    assert.deepEqual(imp.parameters.map((p: { name: string; in: string }) => `${p.in}:${p.name}`), ["path:id", "query:dryRun", "query:spread"]);
    assert.equal(doc.paths["/api/v1/unit-metrics"].get["x-required-scope"], "unit-metrics:read");
    assert.equal(doc.paths["/api/v1/unit-metrics"].post["x-required-scope"], "unit-metrics:write");
    assert.equal(doc.paths["/api/v1/unit-metrics/{id}"].put["x-required-scope"], "unit-metrics:write");
    const pts = doc.paths["/api/v1/unit-metrics/{id}/points"].post;
    assert.equal(pts["x-required-scope"], "unit-metrics:write");
    assert.ok(pts.requestBody.content["application/json"] && pts.requestBody.content["text/csv"], "JSON or CSV body");
    assert.ok(pts.responses["413"] && pts.responses["415"]);
    assert.deepEqual(pts.parameters.map((p: { name: string; in: string }) => `${p.in}:${p.name}`), ["path:id", "query:mode"]);
    assert.equal(doc.paths["/api/v1/unit-metrics/{id}/points"].delete["x-required-scope"], "unit-metrics:write");
    assert.equal(doc.paths["/api/v1/unit-metrics/{id}/sync"], undefined, "CloudWatch sync stays session-only");
    assert.deepEqual(Object.keys(openApiDocument(undefined, { enterprise: true }).paths).length, new Set(V1_OPERATIONS.map((o) => o.path)).size);
    assert.equal(openApiDocument().servers, undefined);
  });
});

describe("shared rate limit", () => {
  it("memory store counts fixed windows", async () => {
    const s = new FilePlatformStore(null);
    const t = new Date("2026-01-01T00:00:10Z");
    for (let i = 0; i < 3; i++) assert.equal(await rateLimited("k1", 3, s, t), false);
    assert.equal(await rateLimited("k1", 3, s, t), true);
    assert.equal(await rateLimited("k2", 3, s, t), false);
    assert.equal(await rateLimited("k1", 3, s, new Date("2026-01-01T00:01:00Z")), false);
  });
  it("pg store upserts one row per key and window, tenant-scoped", async () => {
    const counts = new Map<string, number>();
    const calls: unknown[][] = [];
    const pool = {
      async query(sql: string, params: unknown[] = []) {
        calls.push([sql, params]);
        if (/INSERT INTO rate_limits/.test(sql)) {
          const k = params.join("|");
          counts.set(k, (counts.get(k) ?? 0) + 1);
          return { rows: [{ count: counts.get(k) }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      async connect() {
        return { query: async () => ({ rows: [], rowCount: 0 }), release() {} };
      },
    };
    const a = new PgPlatformStore(pool as never, "t1");
    const b = new PgPlatformStore(pool as never, "t1");
    const t = new Date("2026-01-01T00:00:30Z");
    assert.equal(await a.hit("apikey:x", 60_000, t), 1);
    assert.equal(await b.hit("apikey:x", 60_000, t), 2, "second instance sees the shared count");
    const ins = calls.find((c) => /INSERT INTO rate_limits/.test(c[0] as string))!;
    assert.deepEqual(ins[1], ["t1", "apikey:x", "2026-01-01T00:00:00.000Z"]);
  });
});
