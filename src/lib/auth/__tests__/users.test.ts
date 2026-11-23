import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cookieFor, freshStores, req } from "@/lib/platform/__tests__/helpers";
import { checkPasswordPolicy, createUser, deleteUser, hashPassword, MAX_FAILURES, updateUser, userSub, verifyLogin, verifyPassword } from "../users";

const PW = "correct horse battery 9";
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0]!;

describe("local accounts: passwords", () => {
  it("scrypt hash verifies and is salted", async () => {
    const a = await hashPassword(PW);
    const b = await hashPassword(PW);
    assert.notEqual(a, b);
    assert.equal(await verifyPassword(PW, a), true);
    assert.equal(await verifyPassword(`${PW}x`, a), false);
    assert.equal(await verifyPassword(PW, "garbage"), false);
  });
  it("policy", () => {
    assert.throws(() => checkPasswordPolicy("short"));
    assert.throws(() => checkPasswordPolicy("alice@example.com1", "alice@example.com"));
    assert.equal(checkPasswordPolicy(PW), PW);
  });
});

describe("local accounts: users and login", () => {
  it("create, no hash in output, duplicate email rejected", async () => {
    const { platform } = freshStores();
    const u = await createUser({ email: "Alice@Example.com", role: "editor", password: PW }, "admin", platform);
    assert.equal(u.email, "alice@example.com");
    assert.ok(!("passwordHash" in u));
    await assert.rejects(() => createUser({ email: "alice@example.com", role: "viewer", password: PW }, "admin", platform), /exists/);
    await assert.rejects(() => createUser({ email: "b@example.com", role: "root", password: PW }, "admin", platform), /Role/);
  });
  it("lockout after repeated failures, even with the right password", async () => {
    const { platform } = freshStores();
    await createUser({ email: "a@example.com", role: "viewer", password: PW }, "admin", platform);
    const t0 = 1_800_000_000_000;
    for (let i = 0; i < MAX_FAILURES; i++) assert.equal((await verifyLogin("a@example.com", "wrong-password-123", platform, t0)).ok, false);
    assert.deepEqual(await verifyLogin("a@example.com", PW, platform, t0 + 1000), { ok: false, reason: "locked" });
    assert.equal((await verifyLogin("a@example.com", PW, platform, t0 + 16 * 60_000)).ok, true, "unlocks after 15 min");
    assert.equal((await verifyLogin("nobody@example.com", PW, platform, t0)).ok, false);
  });
  it("self-protection: can't demote, disable or delete yourself", async () => {
    const { platform } = freshStores();
    const u = await createUser({ email: "a@example.com", role: "admin", password: PW }, "admin", platform);
    await assert.rejects(() => updateUser(u.id, { role: "viewer" }, { selfSub: userSub(u) }, platform));
    await assert.rejects(() => updateUser(u.id, { disabled: true }, { selfSub: userSub(u) }, platform));
    await assert.rejects(() => deleteUser(u.id, { selfSub: userSub(u) }, platform));
  });
  it("login route → session with the user's role; role change and disable end the session", async () => {
    freshStores();
    const u = await createUser({ email: "v@example.com", role: "viewer", password: PW, mustChangePassword: false }, "admin");
    const { POST } = await import("@/app/api/auth/login/route");
    const { GET: me } = await import("@/app/api/auth/me/route");
    assert.equal((await POST(req("/api/auth/login", { method: "POST", body: { email: "v@example.com", password: "nope-nope-nope" } }))).status, 401);
    const ok = await POST(req("/api/auth/login", { method: "POST", body: { email: "v@example.com", password: PW } }));
    assert.equal(ok.status, 200);
    const c = cookieOf(ok);
    const who = (await (await me(req("/api/auth/me", { cookie: c }))).json()) as { role: string; via: string };
    assert.deepEqual([who.role, who.via], ["viewer", "password"]);
    const { POST: createVt } = await import("@/app/api/virtual-tags/route");
    assert.equal((await createVt(req("/api/virtual-tags", { method: "POST", cookie: c, body: { key: "T", rules: [] } }))).status, 403, "viewer can't write");
    await updateUser(u.id, { role: "editor" }, {});
    assert.equal((await me(req("/api/auth/me", { cookie: c }))).status, 401, "role change invalidates the session");
    const c2 = cookieOf(await POST(req("/api/auth/login", { method: "POST", body: { email: "v@example.com", password: PW } })));
    assert.equal((await createVt(req("/api/virtual-tags", { method: "POST", cookie: c2, body: { key: "T", rules: [] } }))).status, 200);
    await updateUser(u.id, { disabled: true }, {});
    assert.equal((await me(req("/api/auth/me", { cookie: c2 }))).status, 401);
    assert.equal((await POST(req("/api/auth/login", { method: "POST", body: { email: "v@example.com", password: PW } }))).status, 401);
  });
  it("change own password: needs the current one, renews this session", async () => {
    freshStores();
    await createUser({ email: "p@example.com", role: "viewer", password: PW }, "admin");
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: pw } = await import("@/app/api/auth/password/route");
    const { GET: me } = await import("@/app/api/auth/me/route");
    const l = await login(req("/api/auth/login", { method: "POST", body: { email: "p@example.com", password: PW } }));
    assert.equal(((await l.json()) as { mustChangePassword: boolean }).mustChangePassword, true);
    const c = cookieOf(l);
    assert.equal((await pw(req("/api/auth/password", { method: "POST", cookie: c, body: { current: "wrong-wrong-wrong", next: "a new long passphrase 7" } }))).status, 400);
    const ok = await pw(req("/api/auth/password", { method: "POST", cookie: c, body: { current: PW, next: "a new long passphrase 7" } }));
    assert.equal(ok.status, 200);
    assert.equal((await me(req("/api/auth/me", { cookie: c }))).status, 401, "old session signed out");
    assert.equal((await me(req("/api/auth/me", { cookie: cookieOf(ok) }))).status, 200);
    assert.equal((await pw(req("/api/auth/password", { method: "POST", cookie: await cookieFor("admin"), body: { current: PW, next: "x".repeat(20) } }))).status, 400, "SSO users have no password");
  });
  it("admin users API never returns password hashes", async () => {
    freshStores();
    await createUser({ email: "h@example.com", role: "viewer", password: PW }, "admin");
    const { GET } = await import("@/app/api/admin/users/route");
    const body = await (await GET(req("/api/admin/users", { cookie: await cookieFor("admin") }))).text();
    assert.ok(body.includes("h@example.com"));
    assert.ok(!/passwordHash|scrypt/.test(body));
  });
});
