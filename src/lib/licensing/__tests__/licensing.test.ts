import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { SignJWT, importPKCS8 } from "jose";
import { EE_CATALOG, EE_FEATURES, eeFeatureForPath, eeFeatureForTool } from "@/lib/licensing/features";
import { LICENCE_AUDIENCE, LICENCE_ISSUER, LICENCE_TYP, verifyLicence } from "@/lib/licensing/licence";
import { LICENCE_PUBLIC_KEYS } from "@/lib/licensing/public-keys";
import { isFeatureEnabled, licenceStatus, resetLicenceCache, setLicensedFeaturesForTests } from "@/lib/licensing/gate";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { checkBoundary, importsEe } from "../../../../scripts/check-ee-boundary";
import { ossFiles, OSS_STEPS } from "../../../../scripts/check-oss";
import { allTools, handleMcp, TOOLS } from "@/lib/public-api/mcp";
import { hasEe } from "@/lib/plugins/ee";
import { runJob } from "@/lib/scheduler/jobs";
import { FilePlatformStore } from "@/lib/platform/store";

const pair = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { pub: publicKey.export({ type: "spki", format: "pem" }).toString(), priv: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
};
const A = pair();
const B = pair();
const KEYS = { "test-a": A.pub };
const NOW = new Date("2026-11-17T12:00:00Z");
const sec = (d: Date) => Math.floor(d.getTime() / 1000);

async function issue(o: { priv?: string; kid?: string; typ?: string; iss?: string; aud?: string; exp?: number; nbf?: number; features?: unknown; sub?: string } = {}) {
  const jwt = new SignJWT({ tier: "business", features: o.features ?? ["ask", "sso"] })
    .setProtectedHeader({ alg: "EdDSA", kid: o.kid ?? "test-a", typ: o.typ ?? LICENCE_TYP })
    .setIssuer(o.iss ?? LICENCE_ISSUER)
    .setAudience(o.aud ?? LICENCE_AUDIENCE)
    .setSubject(o.sub ?? "cust_acme")
    .setJti("lic_1")
    .setIssuedAt(sec(NOW) - 60)
    .setExpirationTime(o.exp ?? sec(NOW) + 86400 * 30);
  if (o.nbf) jwt.setNotBefore(o.nbf);
  return jwt.sign(await importPKCS8(o.priv ?? A.priv, "EdDSA"));
}

describe("licence verification (offline Ed25519)", () => {
  test("a valid key enables exactly its listed features", async () => {
    const s = await verifyLicence(await issue(), { keys: KEYS, now: NOW });
    assert.equal(s.state, "valid");
    assert.deepEqual(s.features, ["sso", "ask"]);
    assert.equal(s.licensee, "cust_acme");
    assert.equal(s.tier, "business");
    assert.equal(s.expiresAt, new Date((sec(NOW) + 86400 * 30) * 1000).toISOString());
  });
  test('"*" enables every feature; unknown ids are ignored', async () => {
    assert.deepEqual((await verifyLicence(await issue({ features: ["*"] }), { keys: KEYS, now: NOW })).features, [...EE_FEATURES]);
    assert.deepEqual((await verifyLicence(await issue({ features: ["ask", "teleport", 7] }), { keys: KEYS, now: NOW })).features, ["ask"]);
    assert.deepEqual((await verifyLicence(await issue({ features: "ask" }), { keys: KEYS, now: NOW })).features, []);
  });
  test("no key, garbage, wrong signer, unknown kid, wrong typ/iss/aud all fail closed", async () => {
    assert.equal((await verifyLicence(undefined)).state, "none");
    assert.equal((await verifyLicence("   ")).state, "none");
    for (const bad of [
      "not-a-jwt",
      "a.b.c",
      await issue({ priv: B.priv }),
      await issue({ kid: "other" }),
      await issue({ typ: "JWT" }),
      await issue({ iss: "someone-else" }),
      await issue({ aud: "other-product" }),
      "x".repeat(9000),
    ]) {
      const s = await verifyLicence(bad, { keys: KEYS, now: NOW });
      assert.equal(s.state, "invalid", bad.slice(0, 30));
      assert.deepEqual(s.features, []);
    }
  });
  test("tampered payload is rejected", async () => {
    const [h, p, sig] = (await issue({ features: ["ask"] })).split(".");
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    claims.features = ["*"];
    const forged = [h, Buffer.from(JSON.stringify(claims)).toString("base64url"), sig].join(".");
    assert.equal((await verifyLicence(forged, { keys: KEYS, now: NOW })).state, "invalid");
  });
  test("alg none / HS256 headers are refused before any key use", async () => {
    const hdr = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const body = hdr({ iss: LICENCE_ISSUER, aud: LICENCE_AUDIENCE, sub: "x", iat: 1, exp: 9e9, features: ["*"] });
    for (const alg of ["none", "HS256"]) {
      assert.equal((await verifyLicence(`${hdr({ alg, kid: "test-a", typ: LICENCE_TYP })}.${body}.`, { keys: KEYS, now: NOW })).state, "invalid");
    }
  });
  test("expired and not-yet-valid keys enable nothing", async () => {
    const exp = await verifyLicence(await issue({ exp: sec(NOW) - 1 }), { keys: KEYS, now: NOW });
    assert.equal(exp.state, "expired");
    assert.deepEqual(exp.features, []);
    assert.equal(exp.licensee, "cust_acme");
    const early = await verifyLicence(await issue({ nbf: sec(NOW) + 3600 }), { keys: KEYS, now: NOW });
    assert.equal(early.state, "not-yet-valid");
    assert.deepEqual(early.features, []);
  });
  test("the repo ships public keys only", () => {
    for (const pem of Object.values(LICENCE_PUBLIC_KEYS)) {
      assert.match(pem, /^-----BEGIN PUBLIC KEY-----/);
      assert.doesNotMatch(pem, /PRIVATE/);
    }
  });
});

describe("gate with no licence (core-only deployment)", () => {
  test("every enterprise feature is off by default, and a bad env key changes nothing", async () => {
    resetLicenceCache();
    for (const f of EE_FEATURES) assert.equal(await isFeatureEnabled(f, {}), false, f);
    resetLicenceCache();
    const s = await licenceStatus({ SIGHTLINE_LICENSE_KEY: await issue() });
    assert.equal(s.state, "invalid"); // signed by a test key, not a shipped key
    assert.deepEqual(s.features, []);
    resetLicenceCache();
    assert.equal((await licenceStatus({ SIGHTLINE_LICENSE_FILE: "/nonexistent/licence" })).state, "none");
    resetLicenceCache();
  });
});

describe("feature catalog", () => {
  test("enterprise paths map to their feature, core paths to none", () => {
    assert.equal(eeFeatureForPath("/api/ask"), "ask");
    assert.equal(eeFeatureForPath("/api/v1/ask/"), "ask");
    assert.equal(eeFeatureForPath("/ask"), "ask");
    assert.equal(eeFeatureForPath("/api/%61sk"), "ask");
    assert.equal(eeFeatureForPath("//api//ask"), "ask");
    assert.equal(eeFeatureForPath("/API/ASK"), "ask");
    assert.equal(eeFeatureForPath("/api/iac/repos/x/propose"), "iac-agent");
    assert.equal(eeFeatureForPath("/aws/iac/connections"), "iac-agent");
    assert.equal(eeFeatureForPath("/api/otlp/v1/metrics"), "ai-vendors");
    assert.equal(eeFeatureForPath("/api/kong/v1/log"), "ai-vendors");
    assert.equal(eeFeatureForPath("/api/auth/saml/acs"), "sso");
    assert.equal(eeFeatureForPath("/api/v1/saas-connections/x/workloads"), "saas-connectors");
    assert.equal(eeFeatureForPath("/api/admin/jira/test"), "jira");
    for (const core of ["/", "/app", "/askew", "/api/asking", "/api/aws/costs", "/api/v1/budgets", "/api/auth/login", "/api/auth/mfa/verify", "/llm", "/llm/setup", "/api/ai-spend", "/api/custom-providers", "/api/aws/anomalies", "/api/mcp", "/api/v1/filters/validate", "/aws/costs", "/api/admin/licence"]) {
      assert.equal(eeFeatureForPath(core), null, core);
    }
  });
  test("every ee MCP tool exists (when ee/ is in the build), and every ee path is a real route or page prefix", async () => {
    const fs = await import("node:fs");
    const ee = await hasEe();
    const names = new Set((await allTools()).map((t) => t.name));
    const core = new Set(TOOLS.map((t) => t.name));
    for (const f of EE_FEATURES) {
      for (const t of EE_CATALOG[f].mcpTools) {
        assert.equal(names.has(t), ee, t);
        assert.ok(!core.has(t), `${t} is an ee tool, so it belongs in ee/lib/public-api/mcp-tools.ts`);
      }
      for (const p of EE_CATALOG[f].paths) {
        const dir = p.startsWith("/api/") ? `src/app${p}` : `src/app/(app)${p}`;
        assert.ok(fs.existsSync(dir), `${f}: ${p}`);
      }
    }
    assert.equal(eeFeatureForTool("list_budgets"), null);
  });
});

describe("MCP hides and refuses unlicensed tools", () => {
  const key = { id: "k", name: "t", scopes: ["costs:read", "scans:read", "llm-usage:read", "custom-providers:read", "unit-metrics:read", "iac:read"], createdAt: "", hash: "" } as never;
  test("tools/list omits ee tools without a licence and includes them with one", async () => {
    const list = async (f: Set<never> | Set<string>) => ((await handleMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, key, f as never)) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    const off = await list(new Set());
    assert.ok(off.includes("get_latest_scan"));
    for (const t of ["ask_sightline", "query_costs", "get_llm_usage", "warehouse_workloads", "get_gross_margin"]) assert.ok(!off.includes(t), t);
    const on = await list(new Set(EE_FEATURES));
    // With a licence the ee tools appear if this build includes ee/ (an OSS build has none to show).
    assert.equal(on.includes("ask_sightline") && on.includes("get_llm_usage"), await hasEe());
    assert.ok(on.includes("get_latest_scan"));
  });
  test("tools/call on an unlicensed tool is an error, not a run", async () => {
    const r = (await handleMcp({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ask_sightline", arguments: { question: "x" } } }, key, new Set())) as { result: { isError: boolean; content: { text: string }[] } };
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /Enterprise licence/);
  });
});

describe("scheduler skips unlicensed ee jobs", () => {
  test("the IaC PR refresh does not run without a licence, and does with one", async () => {
    let ran = 0;
    const base = { scanStore: {} as never, platform: new FilePlatformStore(null), send: { fetch }, now: NOW, base: "https://sl.test", refresh: async () => (ran++, { checked: 0, updated: 0 }) } as never as Parameters<typeof runJob>[1];
    const off = await runJob("iac", { ...base, features: new Set() });
    assert.equal(ran, 0);
    assert.deepEqual(off.prRefresh, { skipped: "needs a Sightline Enterprise licence" });
    assert.equal(off.ok, true);
    await runJob("iac", { ...base, features: new Set(["iac-agent"] as const) });
    assert.equal(ran, 1);
  });
});

describe("proxy gate", () => {
  const req = (p: string, headers: Record<string, string> = {}) => new NextRequest(new URL(p, "https://sl.test"), { headers });
  test("unlicensed ee APIs get 402 (even token-authenticated ingest), pages redirect to the app home", async () => {
    setLicensedFeaturesForTests([]);
    const prev = process.env.SIGHTLINE_API_SECRET;
    process.env.SIGHTLINE_API_SECRET = "s3cret-for-tests-only";
    try {
      for (const p of ["/api/ask", "/api/v1/ask", "/api/otlp/v1/metrics", "/api/kong/v1/log", "/api/auth/saml/acs", "/api/iac/repos", "/api/v1/gross-margin"]) {
        const r = await proxy(req(p, { authorization: "Bearer s3cret-for-tests-only" }));
        assert.equal(r.status, 402, p);
        assert.equal(((await r.json()) as { error: string }).error, "Enterprise feature");
      }
      const page = await proxy(req("/aws/iac"));
      assert.equal(page.status, 307);
      assert.equal(new URL(page.headers.get("location")!).pathname, "/app");
      assert.equal(new URL(page.headers.get("location")!).searchParams.get("feature"), "iac-agent");
      // Core is untouched: an authenticated core call passes, an unauthenticated one is still 401.
      assert.equal((await proxy(req("/api/aws/costs", { authorization: "Bearer s3cret-for-tests-only" }))).status, 200);
      assert.equal((await proxy(req("/api/aws/costs"))).status, 401);
    } finally {
      setLicensedFeaturesForTests(null);
      if (prev === undefined) delete process.env.SIGHTLINE_API_SECRET;
      else process.env.SIGHTLINE_API_SECRET = prev;
    }
  });
  test("a licence never bypasses auth or RBAC", async () => {
    setLicensedFeaturesForTests([...EE_FEATURES]);
    const prev = process.env.SIGHTLINE_API_SECRET;
    process.env.SIGHTLINE_API_SECRET = "s3cret-for-tests-only";
    try {
      assert.equal((await proxy(req("/api/ask"))).status, 401);
      assert.equal((await proxy(req("/api/iac/repos", { authorization: "Bearer wrong" }))).status, 401);
      assert.equal((await proxy(req("/ask"))).status, 307);
      assert.equal(new URL((await proxy(req("/ask"))).headers.get("location")!).pathname, "/login");
      assert.equal((await proxy(req("/api/ask", { authorization: "Bearer s3cret-for-tests-only" }))).status, 200);
    } finally {
      setLicensedFeaturesForTests(null);
      if (prev === undefined) delete process.env.SIGHTLINE_API_SECRET;
      else process.env.SIGHTLINE_API_SECRET = prev;
    }
  });
});

describe("open-core boundary", () => {
  test("core never imports ee/; only the two plugin seams load the ee plugin aliases", () => {
    const r = checkBoundary();
    assert.deepEqual(r.violations, [], `core→ee imports (use src/lib/plugins): ${r.violations.join(", ")}`);
    assert.deepEqual(r.strayPluginImports, []);
    assert.deepEqual(r.pluginImporters.sort(), ["src/app/_components/plugins/EeSlot.tsx", "src/lib/plugins/ee.ts"]);
  });
  test("the boundary check resolves relative imports, so only paths into ee/ count", () => {
    assert.equal(importsEe("src/lib/x.ts", "@ee/lib/ask/ask"), true);
    assert.equal(importsEe("src/lib/x.ts", "../../ee/plugin"), true);
    assert.equal(importsEe("scripts/x.ts", "../ee/routes"), true);
    assert.equal(importsEe("src/lib/plugins/hooks.ts", "./ee"), false);
    assert.equal(importsEe("src/lib/plugins/a/b.ts", "../ee"), false);
    assert.equal(importsEe("src/lib/x.ts", "@ee-entry/plugin"), false);
  });
  test("check:oss copies everything except ee/ and runs the full core gate", () => {
    const files = ossFiles();
    assert.ok(files.length > 500);
    assert.ok(files.every((f) => !f.startsWith("ee/")));
    for (const f of ["src/lib/plugins/no-ee/plugin.ts", "src/lib/plugins/no-ee/ui.tsx", "tsconfig.json", "package.json"]) assert.ok(files.includes(f), f);
    assert.deepEqual(OSS_STEPS.map((s) => s.name), ["no ee/ in the copy", "boundary check", "plugin aliases fall back to the stubs", "typecheck", "lint", "build", "core unit tests (no licence)"]);
  });
  test("the ee plugin loads when ee/ is present, and its tools keep their places in tools/list", async () => {
    const fs = await import("node:fs");
    assert.equal(await hasEe(), fs.existsSync("ee/entry/plugin.ts"));
    if (!(await hasEe())) return;
    const names = (await allTools()).map((t) => t.name);
    assert.deepEqual(names.slice(0, 5), ["get_latest_scan", "list_opportunities", "ask_sightline", "query_costs", "list_iac_changes"]);
    assert.ok(names.indexOf("list_saas_connections") === names.indexOf("delete_notification_rule") + 1);
  });
});
