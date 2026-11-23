import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { cookieFor, freshStores, req, API_SECRET } from "./helpers";
import { API_POLICY, isRole, requiredRole, roleAtLeast, type Role } from "@/lib/auth/rbac";
import { authorizeRequest } from "@/lib/auth";
import { classifyPath } from "@/lib/auth/route-access";
import { getPlatformStore } from "@/lib/platform/store";

const API_DIR = path.join(process.cwd(), "src/app/api");

function routeFiles(dir = API_DIR): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) return routeFiles(p);
    return n === "route.ts" ? [p] : [];
  });
}

function routes() {
  return routeFiles().map((file) => {
    const src = readFileSync(file, "utf8");
    const methods = [...src.matchAll(/export (?:async function|const) (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]!);
    const pattern = "/api/" + path.relative(API_DIR, path.dirname(file)).split(path.sep).join("/");
    // Enterprise stubs delegate to ee/routes/<same path>/route.ts: check the real handler there.
    // Without ee/ a stub only answers 404 (and the proxy gates it first), so there is nothing to check.
    const eeFile = path.join(process.cwd(), "ee/routes", path.relative(path.join(process.cwd(), "src/app"), file));
    const handlerSrc = src.includes("eeRoute(") ? (existsSync(eeFile) ? readFileSync(eeFile, "utf8") : null) : src;
    return { file, src, handlerSrc, pattern: pattern.replace(/\/$/, ""), methods };
  });
}

const sample = (pattern: string) => pattern.replace(/\[[^\]]+\]/g, "aws");

describe("RBAC", () => {
  it("every route file and exported method has an explicit policy entry", () => {
    const all = routes();
    assert.ok(all.length >= 30, `found ${all.length} routes`);
    for (const r of all) {
      assert.ok(r.methods.length > 0, `${r.pattern} exports no handlers`);
      const entry = API_POLICY[r.pattern];
      assert.ok(entry, `${r.pattern} is missing from API_POLICY`);
      for (const m of r.methods) assert.ok(entry[m as keyof typeof entry], `${m} ${r.pattern} has no policy`);
    }
    // No stale policy entries.
    const known = new Set(all.map((r) => r.pattern));
    for (const p of Object.keys(API_POLICY)) assert.ok(known.has(p), `policy for missing route ${p}`);
  });

  it("every non-public handler enforces auth in the handler (defence in depth)", () => {
    for (const r of routes()) {
      if (r.handlerSrc === null) continue;
      const needs = r.methods.map((m) => requiredRole(sample(r.pattern), m));
      if (needs.every((n) => n === "api-key")) {
        assert.match(r.handlerSrc, /apiKeyHandler\(|apiKeyAuth\(/, `${r.pattern} must verify an API key`);
        continue;
      }
      if (needs.every((n) => n === "public" || n === "cron")) continue;
      assert.match(r.handlerSrc, /authorizeRequest|guarded\(|setupHandler|moduleSetupHandler/, `${r.pattern} must authorize in the handler`);
    }
  });

  // Viewer-level POSTs with no shared side effects: what-if maths, read-only questions (Ask Sightline), your own password and your own MFA.
  const SELF_SERVICE = new Set(["/api/ai-spend/scenarios", "/api/ask", "/api/auth/password", "/api/auth/mfa/setup", "/api/auth/mfa/enable", "/api/auth/mfa/disable", "/api/auth/mfa/recovery-codes"]);

  it("mutations need at least editor; settings, connections and audit need admin", () => {
    for (const [p, methods] of Object.entries(API_POLICY)) {
      for (const [m, need] of Object.entries(methods)) {
        if (need === "public" || need === "cron" || need === "api-key") continue;
        if (m !== "GET" && !SELF_SERVICE.has(p)) assert.ok(isRole(need) && roleAtLeast(need, "editor"), `${m} ${p} must need editor+`);
        if (/^\/api\/(admin|connect|llm-config|setup\/\[module\](\/(test|external-id))?$)/.test(p) && m !== "GET") assert.equal(need, "admin", `${m} ${p}`);
        if (p.startsWith("/api/admin")) assert.equal(need, "admin", `${m} ${p}`);
      }
    }
    assert.equal(requiredRole("/api/unknown/thing", "GET"), "admin", "unknown routes default to admin");
    assert.equal(requiredRole("/api/scan", "PATCH"), "admin", "unknown methods default to admin");
  });

  it("only login flows and the cron endpoint skip the session gate", () => {
    for (const r of routes()) {
      for (const m of r.methods) {
        const need = requiredRole(sample(r.pattern), m);
        const isPublic = classifyPath(sample(r.pattern)) === "public";
        assert.equal(isPublic, need === "public" || need === "cron" || need === "api-key", `${m} ${r.pattern}`);
      }
    }
  });

  it("every handler returns 401 without credentials and 403 for an insufficient role", async () => {
    freshStores();
    const cookies: Record<Role, string> = { viewer: await cookieFor("viewer"), editor: await cookieFor("editor"), admin: await cookieFor("admin") };
    let checked = 0;
    for (const r of routes()) {
      if (r.handlerSrc === null) continue; // Enterprise stub without ee/: always 404, gated by the proxy
      const mod = (await import(r.file)) as Record<string, (req: Request, ctx?: unknown) => Promise<Response>>;
      for (const m of r.methods) {
        const need = requiredRole(sample(r.pattern), m);
        if (!isRole(need)) continue;
        const url = sample(r.pattern);
        const ctx = { params: Promise.resolve({ module: "aws", id: "x" }) };
        const anon = await mod[m]!(req(url, { method: m, body: m === "GET" ? undefined : {} }), ctx);
        assert.equal(anon.status, 401, `anonymous ${m} ${url}`);
        for (const role of ["viewer", "editor"] as Role[]) {
          if (roleAtLeast(role, need)) continue;
          const res = await mod[m]!(req(url, { method: m, cookie: cookies[role], body: m === "GET" ? undefined : {} }), ctx);
          assert.equal(res.status, 403, `${role} ${m} ${url} should be 403`);
          checked++;
        }
      }
    }
    assert.ok(checked >= 25, `checked ${checked} denials`);
    const denials = (await getPlatformStore().listAudit({ limit: 500 })).filter((e) => e.action === "auth.denied");
    assert.equal(denials.length, checked, "every denial is audited");
  });

  it("API secret and legacy sessions are admin; bad header does not fall back to cookie", async () => {
    freshStores();
    const a = await authorizeRequest(req("/api/admin/audit", { bearer: API_SECRET }));
    assert.ok(a.ok && a.principal.role === "admin" && a.principal.via === "api-secret");
    const l = await authorizeRequest(req("/api/admin/audit", { cookie: await cookieFor("legacy") }));
    assert.ok(l.ok && l.principal.sub === "local-admin");
    const bad = await authorizeRequest(req("/api/scan", { bearer: "wrong", cookie: await cookieFor("admin") }));
    assert.equal(bad.ok, false);
    const v = await authorizeRequest(req("/api/scan", { method: "POST", cookie: await cookieFor("editor") }));
    assert.ok(v.ok);
    const changes = (await getPlatformStore().listAudit()).filter((e) => e.action === "api.change");
    assert.equal(changes.length, 1, "mutations are audited");
  });

  it("middleware enforces roles at the edge too", async () => {
    const { proxy: middleware } = await import("@/proxy");
    const { NextRequest } = await import("next/server");
    const mk = async (p: string, method: string, role: Role) => middleware(new NextRequest(`http://localhost${p}`, { method, headers: { cookie: await cookieFor(role) } }));
    assert.equal((await mk("/api/admin/audit", "GET", "editor")).status, 403);
    assert.equal((await mk("/api/scan", "POST", "viewer")).status, 403);
    assert.notEqual((await mk("/api/scan", "POST", "editor")).status, 403);
    const page = await mk("/admin/audit", "GET", "viewer");
    assert.equal(page.status, 307);
    assert.match(page.headers.get("location") ?? "", /\/app\?forbidden=admin/);
    const cron = await middleware(new NextRequest("http://localhost/api/cron/run", { method: "POST" }));
    assert.notEqual(cron.status, 401, "cron route verifies its own token");
  });
});
