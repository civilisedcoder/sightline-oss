import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cookieFor, freshStores, req } from "./helpers";
import { audit, verifyAuditChain } from "../audit";
import { mapRole, publicAccessView, updateAccessConfig } from "@/lib/auth/access-config";

describe("audit log", () => {
  it("is hash-chained, scrubs secrets and detects tampering", async () => {
    const { platform } = freshStores();
    for (let i = 0; i < 3; i++) await audit({ action: "config.notifications", actor: { sub: "a", via: "local" }, details: { i, apiToken: "SECRET", nested: { password: "P" } as never } }, platform);
    const list = await platform.listAudit({ limit: 10 });
    assert.equal(list.length, 3);
    assert.ok(!JSON.stringify(list).includes("SECRET") && !JSON.stringify(list).includes('"P"'));
    assert.equal(verifyAuditChain(list).ok, true);
    const tampered = list.map((e, i) => (i === 1 ? { ...e, details: { i: 99 } } : e));
    assert.equal(verifyAuditChain(tampered).ok, false);
  });
  it("audit page API is admin-only", async () => {
    freshStores();
    const { GET } = await import("@/app/api/admin/audit/route");
    assert.equal((await GET(req("/api/admin/audit", { cookie: await cookieFor("editor") }))).status, 403);
    assert.equal((await GET(req("/api/admin/audit", { cookie: await cookieFor("admin") }))).status, 200);
  });
});

describe("access config", () => {
  it("maps roles deterministically and ignores unverified email", () => {
    const m = { admins: ["boss@acme.com", "group:FinOps Admins"], editors: ["@acme.com"], viewers: [], defaultRole: "none" as const };
    assert.equal(mapRole({ email: "Boss@acme.com" }, m), "admin");
    assert.equal(mapRole({ email: "x@acme.com", groups: ["FinOps Admins"] }, m), "admin");
    assert.equal(mapRole({ email: "x@acme.com" }, m), "editor");
    assert.equal(mapRole({ email: "x@acme.com", emailVerified: false }, m), null);
    assert.equal(mapRole({ email: "x@other.com" }, { ...m, defaultRole: "viewer" }), "viewer");
  });
  it("seals the client secret and refuses to lock everyone out", async () => {
    const { platform } = freshStores();
    const cfg = await updateAccessConfig({ oidc: { enabled: true, provider: "okta", issuer: "https://acme.okta.com", clientId: "abc", clientSecret: "OIDC-SECRET" } }, platform);
    assert.ok(!JSON.stringify(cfg).includes("OIDC-SECRET"));
    assert.ok(!JSON.stringify(publicAccessView(cfg)).includes("sl1:"));
    await assert.rejects(updateAccessConfig({ localLogin: false }, platform), /locking everyone out/);
    await updateAccessConfig({ localLogin: false, roleMapping: { admins: ["boss@acme.com"] } }, platform);
  });
});
