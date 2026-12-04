import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { freshStores, req } from "@/lib/platform/__tests__/helpers";
import { createUser, firstRunStatus, listUsers } from "../users";
import { proxy } from "../../../proxy";

const PW = "quiet harbour lantern 42";
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0]!;
const redirectOf = async (path: string, cookie?: string) => {
  const res = await proxy(new NextRequest(new URL(path, "http://localhost:3000"), { headers: cookie ? { cookie } : {} }));
  return res.headers.get("location") ? new URL(res.headers.get("location")!).pathname : null;
};

describe("first-run admin setup", () => {
  it("needs setup only while no admin exists; root redirects to setup, then login, then app when signed in", async () => {
    freshStores();
    const { rootDestination } = await import("../root-destination");
    assert.equal(rootDestination({ signedIn: false, needsSetup: true }), "/setup/admin");
    await createUser({ email: "viewer@example.com", role: "viewer", password: PW }, "test");
    assert.deepEqual(await firstRunStatus(), { needsSetup: true }, "a viewer is not an admin");
    await createUser({ email: "admin@example.com", role: "admin", password: PW }, "test");
    assert.deepEqual(await firstRunStatus(), { needsSetup: false });
    assert.equal(rootDestination({ signedIn: false, needsSetup: false }), "/login");
    assert.equal(rootDestination({ signedIn: true, needsSetup: true }), "/app");
  });

  it("creates the first admin, signs them in, and closes afterwards (409)", async () => {
    freshStores();
    const { GET, POST } = await import("@/app/api/auth/setup/route");
    assert.deepEqual(await (await GET()).json(), { needsSetup: true, authConfigured: true });
    const res = await POST(req("/api/auth/setup", { method: "POST", body: { email: "Admin@Example.com", password: PW, confirmPassword: PW } }));
    assert.equal(res.status, 200);
    const c = cookieOf(res);
    assert.match(c, /sightline_auth=/);
    const { GET: me } = await import("@/app/api/auth/me/route");
    const who = (await (await me(req("/api/auth/me", { cookie: c }))).json()) as { role: string; email: string };
    assert.deepEqual([who.role, who.email], ["admin", "admin@example.com"]);
    const users = await listUsers();
    assert.equal(users.length, 1);
    assert.equal(users[0]!.mustChangePassword, false, "the admin chose the password");

    const again = await POST(req("/api/auth/setup", { method: "POST", body: { email: "intruder@example.com", password: PW } }));
    assert.equal(again.status, 409, "no takeover once an admin exists");
    assert.equal((await listUsers()).length, 1);
    assert.deepEqual(await (await GET()).json(), { needsSetup: false, authConfigured: true });

    // Signed in at / → app (proxy lets / through; the page redirects).
    assert.equal(await redirectOf("/", c), null);
  });

  it("a disabled admin still closes first-run", async () => {
    const { platform } = freshStores();
    const u = await createUser({ email: "a@example.com", role: "admin", password: PW }, "test", platform);
    const { updateUser } = await import("../users");
    await updateUser(u.id, { disabled: true }, {}, platform);
    assert.deepEqual(await firstRunStatus(platform), { needsSetup: false });
  });

  it("concurrent first-run requests: exactly one admin is created", async () => {
    freshStores();
    const { POST } = await import("@/app/api/auth/setup/route");
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => POST(req("/api/auth/setup", { method: "POST", body: { email: `admin${i}@example.com`, password: PW } })))
    );
    const codes = results.map((r) => r.status).sort();
    assert.equal(codes.filter((c) => c === 200).length, 1, codes.join(","));
    assert.equal(codes.filter((c) => c === 409).length, 7, codes.join(","));
    assert.equal((await listUsers()).filter((u) => u.role === "admin").length, 1);
  });

  it("enforces the existing password policy, matching passwords, valid email; refuses cross-site and non-JSON posts", async () => {
    freshStores();
    const { POST } = await import("@/app/api/auth/setup/route");
    const post = (body: unknown, headers?: Record<string, string>) => POST(req("/api/auth/setup", { method: "POST", body, headers }));
    assert.equal((await post({ email: "a@example.com", password: "short" })).status, 400);
    assert.equal((await post({ email: "a@example.com", password: "password1234" })).status, 400);
    assert.equal((await post({ email: "not-an-email", password: PW })).status, 400);
    assert.equal((await post({ email: "a@example.com", password: PW, confirmPassword: `${PW}x` })).status, 400);
    assert.equal((await post({ email: "a@example.com", password: PW }, { origin: "https://evil.example" })).status, 403);
    assert.equal((await post({ email: "a@example.com", password: PW }, { origin: "http://localhost" })).status, 200);
    assert.equal((await listUsers()).length, 1);
    const form = await POST(new Request("http://localhost/api/auth/setup", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "email=b@example.com&password=x" }));
    assert.equal(form.status, 415);
  });

  it("the SIGHTLINE_API_SECRET login still works after first-run", async () => {
    freshStores();
    const { POST: setup } = await import("@/app/api/auth/setup/route");
    await setup(req("/api/auth/setup", { method: "POST", body: { email: "a@example.com", password: PW } }));
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { API_SECRET } = await import("@/lib/platform/__tests__/helpers");
    assert.equal((await login(req("/api/auth/login", { method: "POST", body: { secret: API_SECRET } }))).status, 200);
    assert.equal((await login(req("/api/auth/login", { method: "POST", body: { email: "a@example.com", password: PW } }))).status, 200);
  });
});
