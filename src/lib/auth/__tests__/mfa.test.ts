import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { cookieFor, freshStores, req } from "@/lib/platform/__tests__/helpers";
import { base32Decode, base32Encode, confirmEnrolment, hotp, matchStep, otpauthUri, startEnrolment, stepAt, totp, verifyMfa } from "../mfa";
import { createUser, getUser, listUsers, MAX_FAILURES, updateUser } from "../users";

const PW = "correct horse battery 9";
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0]!;
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;

afterEach(() => {
  delete process.env.SIGHTLINE_REQUIRE_MFA;
});

describe("MFA: TOTP primitives", () => {
  it("matches the RFC 4226 / RFC 6238 SHA-1 test vectors", () => {
    const k = Buffer.from("12345678901234567890");
    assert.deepEqual([0, 1, 2, 9].map((c) => hotp(k, c)), ["755224", "287082", "359152", "520489"]);
    assert.equal(hotp(k, stepAt(59_000), 8), "94287082");
    assert.equal(hotp(k, stepAt(1111111109_000), 8), "07081804");
    assert.equal(hotp(k, stepAt(2000000000_000), 8), "69279037");
  });
  it("base32 round-trips and builds an otpauth URI", () => {
    const b = Buffer.from("hello mfa world!!!!!");
    assert.deepEqual(base32Decode(base32Encode(b)), b);
    assert.equal(base32Encode(Buffer.from("foobar")), "MZXW6YTBOI");
    assert.match(otpauthUri("a@example.com", "ABC"), /^otpauth:\/\/totp\/Sightline%3Aa%40example\.com\?secret=ABC&issuer=Sightline&algorithm=SHA1&digits=6&period=30$/);
  });
  it("accepts ±1 step, refuses older or replayed steps and non-numeric codes", () => {
    const k = Buffer.from("12345678901234567890");
    const t = 1_800_000_000_000;
    const s = stepAt(t);
    assert.equal(matchStep(k, totp(k, t), t), s);
    assert.equal(matchStep(k, totp(k, t - 30_000), t), s - 1);
    assert.equal(matchStep(k, totp(k, t + 30_000), t), s + 1);
    assert.equal(matchStep(k, totp(k, t - 60_000), t), undefined);
    assert.equal(matchStep(k, totp(k, t), t, s), undefined, "replay");
    assert.equal(matchStep(k, "12345a", t), undefined);
  });
});

async function enrolled(email = "m@example.com", role: "viewer" | "admin" = "viewer") {
  const u = await createUser({ email, role, password: PW, mustChangePassword: false }, "admin");
  const { secret } = await startEnrolment(u.id);
  const k = base32Decode(secret);
  // Enrol 90 s ago so "now" codes are newer than the enrolment step.
  const t = Date.now() - 90_000;
  const { recoveryCodes } = await confirmEnrolment(u.id, totp(k, t), undefined, t);
  return { u, k, recoveryCodes };
}

describe("MFA: enrolment and storage", () => {
  it("stores only a sealed secret and hashed recovery codes; never returned by the users API", async () => {
    freshStores();
    const { u, k, recoveryCodes } = await enrolled();
    assert.equal(recoveryCodes.length, 10);
    assert.equal(new Set(recoveryCodes).size, 10);
    const raw = JSON.stringify(await listUsers());
    assert.ok(!raw.includes(base32Encode(k)), "secret sealed at rest");
    for (const c of recoveryCodes) assert.ok(!raw.includes(c), "recovery codes hashed");
    const { GET } = await import("@/app/api/admin/users/route");
    const body = await (await GET(req("/api/admin/users", { cookie: await cookieFor("admin") }))).text();
    assert.ok(body.includes('"mfaEnabled":true'));
    assert.ok(!/sl1:|"mfa"|recovery"/.test(body));
    await assert.rejects(startEnrolment(u.id), /already on/);
  });
  it("a wrong first code doesn't enable MFA", async () => {
    freshStores();
    const u = await createUser({ email: "w@example.com", role: "viewer", password: PW }, "admin");
    await startEnrolment(u.id);
    await assert.rejects(confirmEnrolment(u.id, "000000"), /isn't right/);
    assert.equal((await getUser(u.id))!.mfa, undefined);
  });
});

describe("MFA: login", () => {
  it("password alone gives a challenge, not a session; a code turns it into one; codes can't be replayed", async () => {
    freshStores();
    const { k } = await enrolled();
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: verify } = await import("@/app/api/auth/mfa/verify/route");
    const { GET: me } = await import("@/app/api/auth/me/route");
    const l = await login(req("/api/auth/login", { method: "POST", body: { email: "m@example.com", password: PW } }));
    assert.equal(l.status, 200);
    assert.equal(l.headers.get("set-cookie"), null, "no session before the second factor");
    const { challenge, mfaRequired } = await json(l);
    assert.equal(mfaRequired, true);
    // The challenge is not a session cookie.
    assert.equal((await me(req("/api/auth/me", { cookie: `sightline_auth=${challenge}` }))).status, 401);
    // And a session token is not a challenge.
    const sessionTok = (await cookieFor("admin")).split("=")[1];
    assert.equal((await verify(req("/api/auth/mfa/verify", { method: "POST", body: { challenge: sessionTok, code: totp(k, Date.now()) } }))).status, 401);
    assert.equal((await verify(req("/api/auth/mfa/verify", { method: "POST", body: { challenge, code: "000000" } }))).status, 401);
    const code = totp(k, Date.now());
    const ok = await verify(req("/api/auth/mfa/verify", { method: "POST", body: { challenge, code } }));
    assert.equal(ok.status, 200);
    assert.equal((await me(req("/api/auth/me", { cookie: cookieOf(ok) }))).status, 200);
    assert.equal((await verify(req("/api/auth/mfa/verify", { method: "POST", body: { challenge, code } }))).status, 401, "replay refused");
  });

  it("recovery codes work once each", async () => {
    freshStores();
    const { u, recoveryCodes } = await enrolled();
    const r1 = await verifyMfa(u.id, { recoveryCode: recoveryCodes[0]!.toUpperCase() });
    assert.equal(r1.ok, true);
    assert.equal(r1.ok && r1.recoveryLeft, 9);
    assert.equal((await verifyMfa(u.id, { recoveryCode: recoveryCodes[0] })).ok, false);
  });

  it("wrong codes lock the account, and a known password can't reset the budget", async () => {
    freshStores();
    const { u, k } = await enrolled();
    const { POST: login } = await import("@/app/api/auth/login/route");
    const t = Date.now();
    for (let i = 0; i < MAX_FAILURES - 1; i++) {
      assert.equal((await verifyMfa(u.id, { code: "000000" }, undefined, t)).ok, false);
      // Correct password in between must not clear the failures.
      assert.equal((await login(req("/api/auth/login", { method: "POST", body: { email: "m@example.com", password: PW } }))).status, 200);
    }
    assert.deepEqual(await verifyMfa(u.id, { code: "000000" }, undefined, t), { ok: false, reason: "locked" });
    assert.deepEqual(await verifyMfa(u.id, { code: totp(k, t) }, undefined, t), { ok: false, reason: "locked" }, "even the right code while locked");
  });

  it("enabling ends other sessions; disabling needs a code; admins can reset it", async () => {
    freshStores();
    const u = await createUser({ email: "s@example.com", role: "viewer", password: PW, mustChangePassword: false }, "admin");
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: setup } = await import("@/app/api/auth/mfa/setup/route");
    const { POST: enable } = await import("@/app/api/auth/mfa/enable/route");
    const { POST: disable } = await import("@/app/api/auth/mfa/disable/route");
    const { GET: status } = await import("@/app/api/auth/mfa/route");
    const { GET: me } = await import("@/app/api/auth/me/route");
    const c1 = cookieOf(await login(req("/api/auth/login", { method: "POST", body: { email: "s@example.com", password: PW } })));
    const c2 = cookieOf(await login(req("/api/auth/login", { method: "POST", body: { email: "s@example.com", password: PW } })));
    const { secret } = (await json(await setup(req("/api/auth/mfa/setup", { method: "POST", cookie: c1 })))) as { secret: string };
    const k = base32Decode(secret);
    const en = await enable(req("/api/auth/mfa/enable", { method: "POST", cookie: c1, body: { code: totp(k, Date.now()) } }));
    assert.equal(en.status, 200);
    assert.equal(((await json(en)).recoveryCodes as string[]).length, 10);
    assert.equal((await me(req("/api/auth/me", { cookie: c2 }))).status, 401, "other session ended");
    const c3 = cookieOf(en);
    assert.equal((await json(await status(req("/api/auth/mfa", { cookie: c3 })))).enabled, true);
    assert.equal((await disable(req("/api/auth/mfa/disable", { method: "POST", cookie: c3, body: { code: "000000" } }))).status, 400);
    assert.equal((await setup(req("/api/auth/mfa/setup", { method: "POST", cookie: await cookieFor("admin") }))).status, 400, "SSO users use their IdP's MFA");
    await updateUser(u.id, { resetMfa: true }, {});
    assert.equal((await getUser(u.id))!.mfa, undefined);
    assert.equal((await me(req("/api/auth/me", { cookie: c3 }))).status, 401, "reset signs the user out");
  });

  it("SIGHTLINE_REQUIRE_MFA=1: un-enrolled local accounts can only reach account and MFA routes", async () => {
    freshStores();
    process.env.SIGHTLINE_REQUIRE_MFA = "1";
    await createUser({ email: "r@example.com", role: "editor", password: PW, mustChangePassword: false }, "admin");
    const { POST: login } = await import("@/app/api/auth/login/route");
    const l = await login(req("/api/auth/login", { method: "POST", body: { email: "r@example.com", password: PW } }));
    assert.equal((await json(l.clone())).mfaSetupRequired, true);
    const c = cookieOf(l);
    const { GET: me } = await import("@/app/api/auth/me/route");
    const { GET: status } = await import("@/app/api/auth/mfa/route");
    const { POST: createVt } = await import("@/app/api/virtual-tags/route");
    assert.equal((await json(await me(req("/api/auth/me", { cookie: c })))).mfaPending, true);
    assert.equal((await status(req("/api/auth/mfa", { cookie: c }))).status, 200);
    const blocked = await createVt(req("/api/virtual-tags", { method: "POST", cookie: c, body: { key: "T", rules: [] } }));
    assert.equal(blocked.status, 403);
    assert.equal((await json(blocked)).error, "MFA required");
  });
});
