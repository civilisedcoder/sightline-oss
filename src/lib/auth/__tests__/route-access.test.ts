import { createSessionToken } from "@/lib/auth/session";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { classifyPath, safeNextPath } from "../route-access";
import { proxy as middleware } from "../../../proxy";

test("public routes: root (redirects), first-run setup, login, auth APIs, static assets", () => {
  for (const p of ["/", "/setup/admin", "/setup/admin/", "/login", "/api/auth/setup", "/api/auth/login", "/api/auth/logout", "/_next/static/chunks/x.js", "/favicon.ico"]) {
    assert.equal(classifyPath(p), "public", p);
  }
});

test("dashboard share links: only /share/<token> and its PDF are public", () => {
  assert.equal(classifyPath("/share/abc_DEF-123"), "public");
  assert.equal(classifyPath("/api/share/abc_DEF-123/pdf"), "public");
  for (const p of ["/share", "/share/a/b"]) assert.equal(classifyPath(p), "private-page", p);
  for (const p of ["/api/share", "/api/share/abc", "/api/share/abc/pdf/x", "/api/dashboards/d/shares"]) assert.equal(classifyPath(p), "private-api", p);
  assert.equal(safeNextPath("/share/abc"), "/app", "a share link is never a post-login target");
});

test("app pages are private", () => {
  for (const p of ["/app", "/aws", "/llm", "/llm/providers", "/aws/settings", "/aws/opportunities", "/aws/findings", "/aws/scans", "/aws/accounts", "/llm/settings", "/aws/connect", "/connect/x", "/demo-not-really", "/loginx", "/unknown"]) {
    assert.equal(classifyPath(p), "private-page", p);
  }
});

test("otlp ingest is public; telemetry admin APIs stay private", () => {
  for (const p of ["/api/otlp/v1/metrics", "/api/otlp/v1/logs", "/api/otlp/v1/traces", "/api/otlp/v1/usage"]) assert.equal(classifyPath(p), "public", p);
  for (const p of ["/api/otlp", "/api/otlp/v1", "/api/llm-usage/telemetry", "/api/llm-usage/telemetry/tel-1/rotate"]) assert.equal(classifyPath(p), "private-api", p);
  assert.equal(classifyPath("/api/kong/v1/log"), "public");
  for (const p of ["/api/kong", "/api/kong/v1", "/api/kong/v1/log/extra", "/api/kong/v1/admin"]) assert.equal(classifyPath(p), "private-api", p);
});

test("all other APIs are private", () => {
  for (const p of ["/api", "/api/scan", "/api/scan/runs", "/api/scan/export", "/api/connect", "/api/llm-config", "/api/opportunities/x/explain", "/api/auth/login/extra"]) {
    assert.equal(classifyPath(p), "private-api", p);
  }
});

async function run(path: string, headers: Record<string, string> = {}) {
  return await middleware(new NextRequest(new URL(path, "http://localhost:3000"), { headers }));
}

test("middleware: public paths pass without a secret", async () => {
  process.env.SIGHTLINE_API_SECRET = "s3cret-test";
  for (const p of ["/", "/setup/admin", "/login"]) {
    const res = await run(p);
    assert.equal(res.headers.get("x-middleware-next"), "1", p);
  }
});

test("middleware: private page redirects to /login?next=", async () => {
  process.env.SIGHTLINE_API_SECRET = "s3cret-test";
  const res = await run("/app");
  assert.equal(res.status, 307);
  const loc = new URL(res.headers.get("location") ?? "");
  assert.equal(loc.pathname, "/login");
  assert.equal(loc.searchParams.get("next"), "/app");
});

test("middleware: private API returns 401 JSON without secret, passes with it", async () => {
  process.env.SIGHTLINE_API_SECRET = "s3cret-test";
  const denied = await run("/api/scan/runs");
  assert.equal(denied.status, 401);
  assert.equal(((await denied.json()) as { error: string }).error, "Unauthorized");
  assert.equal((await run("/api/scan/runs", { authorization: "Bearer wrong" })).status, 401);
  assert.equal((await run("/api/scan/runs", { authorization: "Bearer s3cret-test" })).headers.get("x-middleware-next"), "1");
  assert.equal((await run("/app", { "x-sightline-secret": "s3cret-test" })).headers.get("x-middleware-next"), "1");
  // Legacy raw-secret cookies are rejected; only signed sessions pass.
  assert.equal((await run("/aws/scans", { cookie: "sightline_auth=s3cret-test" })).status, 307);
  const { token } = await createSessionToken();
  assert.equal((await run("/aws/scans", { cookie: `sightline_auth=${token}` })).headers.get("x-middleware-next"), "1");
  const forged = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
  assert.equal((await run("/api/scan/runs", { cookie: `sightline_auth=${forged}` })).status, 401);
});

test("middleware: secret unset → API 503, pages to login setup", async () => {
  delete process.env.SIGHTLINE_API_SECRET;
  assert.equal((await run("/api/scan")).status, 503);
  const res = await run("/aws/opportunities");
  const loc = new URL(res.headers.get("location") ?? "");
  assert.equal(loc.pathname, "/login");
  assert.equal(loc.searchParams.get("setup"), "1");
  assert.equal((await run("/setup/admin")).headers.get("x-middleware-next"), "1");
  // Removed marketing pages are public only so next.config can redirect them to /docs.
  for (const p of ["/demo", "/pricing", "/product"]) assert.equal(classifyPath(p), "public", p);
});

test("safeNextPath only allows same-origin relative paths", () => {
  assert.equal(safeNextPath("/opportunities?x=1"), "/opportunities?x=1");
  assert.equal(safeNextPath(null), "/app");
  for (const bad of ["//evil.com", "https://evil.com", "/\\evil.com", "javascript:alert(1)", "evil.com", "/login", "/api/auth/logout"]) {
    const out = safeNextPath(bad);
    assert.equal(out, "/app", bad);
  }
});


test("public product, docs and screenshot routes do not open neighbouring app routes", () => {
  for (const p of ["/docs", "/docs/user/getting-started", "/screenshots/aws-overview.webp"]) assert.equal(classifyPath(p), "public", p);
  for (const p of ["/docs-private", "/pricing/private", "/product/private", "/screenshots-private", "/api/docs", "/aws/reports", "/setup", "/setup/admin/x"]) assert.notEqual(classifyPath(p), "public", p);
});

test("API explorer and its bundled Swagger UI are public; nothing else under /vendor is", () => {
  for (const p of ["/docs/api/explorer", "/vendor/swagger-ui/swagger-ui-bundle.js", "/vendor/swagger-ui/swagger-ui.css", "/api/v1/openapi.json"]) assert.equal(classifyPath(p), "public", p);
  for (const p of ["/vendor", "/vendor/other.js", "/vendor/swagger-ui-private/x.js"]) assert.notEqual(classifyPath(p), "public", p);
});
