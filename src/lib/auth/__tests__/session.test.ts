import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  constantTimeEqualEdge,
  createSessionToken,
  readCookie,
  sessionTtlSeconds,
  shouldUseSecureCookie,
  verifySessionToken,
} from "@/lib/auth/session";
import { authorizeRequest, buildSessionCookie, clearAuthCookie, secretsMatch } from "@/lib/auth";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { POST as logoutPOST } from "@/app/api/auth/logout/route";

const ENV = ["SIGHTLINE_API_SECRET", "SIGHTLINE_SESSION_SECRET", "SIGHTLINE_SESSION_TTL_HOURS", "SIGHTLINE_COOKIE_SECURE"];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("session tokens", () => {
  it("signs and verifies; never contains the secret", async () => {
    process.env.SIGHTLINE_API_SECRET = "very-secret-value";
    const { token, payload } = await createSessionToken({ nowMs: 1_000_000_000_000 });
    assert.ok(!token.includes("very-secret-value"));
    assert.equal(payload.exp - payload.iat, 12 * 3600);
    assert.match(payload.sid, /^[A-Za-z0-9_-]{22}$/);
    const ok = await verifySessionToken(token, { nowMs: 1_000_000_000_000 + 1000 });
    assert.equal(ok.ok, true);
  });

  it("rejects expired, tampered, wrong-key and malformed tokens", async () => {
    process.env.SIGHTLINE_API_SECRET = "k1";
    const now = Date.now();
    const { token } = await createSessionToken({ nowMs: now, ttlSeconds: 60 });
    assert.deepEqual(await verifySessionToken(token, { nowMs: now + 61_000 }), { ok: false, reason: "expired" });
    const [v, body, sig] = token.split(".");
    const forgedBody = Buffer.from(JSON.stringify({ sid: "x", iat: 0, exp: 9_999_999_999 })).toString("base64url");
    assert.equal((await verifySessionToken(`${v}.${forgedBody}.${sig}`)).ok, false);
    assert.equal((await verifySessionToken(`${v}.${body}.${sig!.slice(0, -4)}AAAA`)).ok, false);
    assert.equal((await verifySessionToken(token, { secret: "other" })).ok, false);
    for (const bad of ["", "k1", "v1.a", "v2.a.b", "v1.@@.@@", "x".repeat(2000)]) {
      assert.equal((await verifySessionToken(bad)).ok, false, bad.slice(0, 10));
    }
    // Rotating SIGHTLINE_SESSION_SECRET invalidates sessions.
    process.env.SIGHTLINE_SESSION_SECRET = "rotated";
    assert.equal((await verifySessionToken(token, { nowMs: now })).ok, false);
  });

  it("TTL from SIGHTLINE_SESSION_TTL_HOURS (default 12h, bad values ignored)", () => {
    delete process.env.SIGHTLINE_SESSION_TTL_HOURS;
    assert.equal(sessionTtlSeconds(), 43200);
    process.env.SIGHTLINE_SESSION_TTL_HOURS = "2";
    assert.equal(sessionTtlSeconds(), 7200);
    process.env.SIGHTLINE_SESSION_TTL_HOURS = "-1";
    assert.equal(sessionTtlSeconds(), 43200);
  });

  it("constant-time comparisons (Node + Edge) handle unequal lengths", async () => {
    assert.equal(secretsMatch("abc", "abc"), true);
    assert.equal(secretsMatch("abc", "abcd"), false);
    assert.equal(secretsMatch("", ""), false);
    assert.equal(secretsMatch(null, "abc"), false);
    assert.equal(await constantTimeEqualEdge("abc", "abc"), true);
    assert.equal(await constantTimeEqualEdge("abc", "abd"), false);
    assert.equal(await constantTimeEqualEdge("a", "a".repeat(500)), false);
  });
});

describe("cookie Secure flag", () => {
  const req = (url: string, h: Record<string, string> = {}) => ({ url, headers: new Headers(h) });
  it("Secure on https / forwarded https, not on plain http", () => {
    delete process.env.SIGHTLINE_COOKIE_SECURE;
    assert.equal(shouldUseSecureCookie(req("https://s.example.com/api/auth/login")), true);
    assert.equal(shouldUseSecureCookie(req("http://10.0.0.5:3000/x")), false);
    assert.equal(shouldUseSecureCookie(req("http://internal:3000/x", { "x-forwarded-proto": "https" })), true);
    assert.equal(shouldUseSecureCookie(req("https://x/x", { "x-forwarded-proto": "http" })), false);
  });
  it("SIGHTLINE_COOKIE_SECURE forces it", () => {
    process.env.SIGHTLINE_COOKIE_SECURE = "true";
    assert.equal(shouldUseSecureCookie(req("http://10.0.0.5/x")), true);
    process.env.SIGHTLINE_COOKIE_SECURE = "false";
    assert.equal(shouldUseSecureCookie(req("https://x/x")), false);
  });
  it("builds httpOnly SameSite=Lax cookies", async () => {
    process.env.SIGHTLINE_API_SECRET = "s";
    delete process.env.SIGHTLINE_COOKIE_SECURE;
    const c = await buildSessionCookie(req("https://x/api/auth/login"));
    assert.match(c, /^sightline_auth=v1\.[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=43200; Secure$/);
    assert.equal(clearAuthCookie(req("http://x/")), "sightline_auth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
  });
});

describe("login / logout / authorizeRequest", () => {
  const login = (secret: unknown, url = "http://localhost:3000/api/auth/login") =>
    loginPOST(new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ secret }) }));

  it("issues a signed session (not the secret) that authorizes API calls", async () => {
    process.env.SIGHTLINE_API_SECRET = "the-api-secret";
    assert.equal((await login("wrong")).status, 401);
    assert.equal((await login(123)).status, 401);
    const res = await login("the-api-secret");
    assert.equal(res.status, 200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    assert.ok(!setCookie.includes("the-api-secret"));
    assert.ok(!/Secure/.test(setCookie), "plain http login works (no Secure)");
    const token = readCookie(setCookie.split(";")[0], "sightline_auth");
    assert.ok(token?.startsWith("v1."));
    const ok = await authorizeRequest(new Request("http://x/api/scan", { headers: { cookie: `sightline_auth=${token}` } }));
    assert.equal(ok.ok, true);
    // Legacy raw-secret cookie is rejected.
    const legacy = await authorizeRequest(new Request("http://x/api/scan", { headers: { cookie: "sightline_auth=the-api-secret" } }));
    assert.equal(legacy.ok, false);
    // Header auth still works; a wrong header doesn't fall back to the cookie.
    assert.equal((await authorizeRequest(new Request("http://x", { headers: { "x-sightline-secret": "the-api-secret" } }))).ok, true);
    const mixed = await authorizeRequest(new Request("http://x", { headers: { authorization: "Bearer nope", cookie: `sightline_auth=${token}` } }));
    assert.equal(mixed.ok, false);

    const https = await login("the-api-secret", "https://sightline.example.com/api/auth/login");
    assert.match(https.headers.get("set-cookie") ?? "", /; Secure$/);

    const out = await logoutPOST(new Request("http://localhost:3000/api/auth/logout", { method: "POST" }));
    assert.match(out.headers.get("set-cookie") ?? "", /^sightline_auth=; .*Max-Age=0/);
  });
});
