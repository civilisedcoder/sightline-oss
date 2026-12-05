import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { FilePlatformStore } from "@/lib/platform/store";
import { compareSemver, parseSemver, plainVersion } from "@/lib/updates/semver";
import { ENTERPRISE_MANIFEST_URL, OSS_IMAGE, OSS_RELEASES_URL, parseGithubRelease, parseManifest, runUpdateCheck, updateCheckDue, updateConfig, updateStatus } from "@/lib/updates/check";
import { MANIFEST_TYP } from "@/lib/pricing/signed";
import { SchemaError } from "@/lib/pricing/validate";
import { buildInfo, VERSION } from "@/lib/version";
import { testKey } from "@/lib/pricing/__tests__/helpers";

const release = (tag: string, over: Record<string, unknown> = {}) => ({ tag_name: tag, html_url: `https://github.com/civilisedcoder/sightline-oss/releases/tag/${tag}`, published_at: "2026-12-01T10:00:00Z", draft: false, prerelease: false, ...over });
const manifest = (version: string, edition = "enterprise") => ({ schema: 1, kind: "sightline-release-manifest", edition, latest: { version, notesUrl: "https://signalcost.com/sightline/enterprise/releases/" + version, image: "registry.example.com/sightline/enterprise", publishedAt: "2026-12-01T10:00:00Z" } });

describe("updates: semver", () => {
  it("parses and orders versions, prereleases before releases", () => {
    assert.deepEqual(parseSemver("v1.2.3-rc.1+build.5"), { major: 1, minor: 2, patch: 3, pre: ["rc", "1"] });
    assert.equal(parseSemver("1.2"), null);
    assert.equal(compareSemver("0.2.0", "0.1.9"), 1);
    assert.equal(compareSemver("1.0.0", "1.0.0-rc.1"), 1);
    assert.equal(compareSemver("1.0.0-rc.2", "1.0.0-rc.10"), -1);
    assert.equal(compareSemver("1.0.0-alpha", "1.0.0-1"), 1);
    assert.equal(compareSemver("v1.0.0", "1.0.0"), 0);
    assert.equal(compareSemver("1.0.0+a", "1.0.0+b"), 0);
    assert.equal(compareSemver("latest", "1.0.0"), null);
    assert.equal(plainVersion(" v2.0.1"), "2.0.1");
  });
});

describe("updates: version and build info", () => {
  it("reports the package version and validated build metadata", () => {
    assert.match(VERSION, /^\d+\.\d+\.\d+/);
    assert.deepEqual(buildInfo({ SIGHTLINE_BUILD_SHA: "ABCDEF1234567890", SIGHTLINE_BUILD_DATE: "2026-12-05T10:00:00Z" }), { version: VERSION, commit: "abcdef123456", buildDate: "2026-12-05T10:00:00.000Z" });
    assert.deepEqual(buildInfo({ SIGHTLINE_BUILD_SHA: "<script>", SIGHTLINE_BUILD_DATE: "yesterday" }), { version: VERSION });
  });
});

describe("updates: release check", () => {
  it("config: Community → GitHub releases of the public repo; Enterprise → signed manifest on signalcost.com; opt-out", () => {
    const oss = updateConfig("community", {});
    assert.equal(oss.url, OSS_RELEASES_URL);
    assert.equal(oss.format, "github");
    assert.equal(oss.enabled, true);
    assert.equal(oss.intervalHours, 168);
    const ee = updateConfig("enterprise", {});
    assert.equal(ee.url, ENTERPRISE_MANIFEST_URL);
    assert.equal(ee.format, "manifest");
    assert.equal(ee.url, "https://signalcost.com/sightline/enterprise/releases/latest.jws");
    const custom = updateConfig("enterprise", { SIGHTLINE_UPDATE_URL: "https://updates.example.com/latest.jws" });
    assert.equal(custom.url, "https://updates.example.com/latest.jws");
    assert.equal(updateConfig("community", { SIGHTLINE_UPDATE_CHECK: "off" }).enabled, false);
    assert.equal(updateConfig("community", { SIGHTLINE_UPDATE_URL: "http://evil.example/x" }).url, OSS_RELEASES_URL);
  });

  it("parses GitHub releases strictly", () => {
    assert.deepEqual(parseGithubRelease(release("v0.3.0")), { version: "0.3.0", publishedAt: "2026-12-01T10:00:00Z", notesUrl: "https://github.com/civilisedcoder/sightline-oss/releases/tag/v0.3.0", image: OSS_IMAGE, helmChart: "oci://ghcr.io/civilisedcoder/charts/sightline" });
    assert.throws(() => parseGithubRelease(release("v0.3.0", { prerelease: true })), SchemaError);
    assert.throws(() => parseGithubRelease(release("nightly")), SchemaError);
    assert.throws(() => parseGithubRelease(release("v0.3.0", { html_url: "https://evil.example/r" })), SchemaError);
  });

  it("parses manifests strictly and refuses the other edition's manifest", () => {
    assert.equal(parseManifest(JSON.stringify(manifest("1.4.0")), "enterprise").version, "1.4.0");
    assert.throws(() => parseManifest(JSON.stringify(manifest("1.4.0", "community")), "enterprise"), /community edition/);
    assert.throws(() => parseManifest(JSON.stringify({ ...manifest("1.4.0"), latest: { ...manifest("1.4.0").latest, image: "registry.example.com/x:latest; rm -rf" } })), SchemaError);
    assert.throws(() => parseManifest("{}"), SchemaError);
  });

  it("Community: finds a newer release, sends no identifiers, reuses the ETag, and is quiet on errors", async () => {
    const store = new FilePlatformStore(null);
    const cfg = updateConfig("community", {});
    const seen: { url: string; headers: Record<string, string> }[] = [];
    let reply: () => Response = () => Response.json(release("v99.0.0"), { headers: { etag: 'W/"abc"' } });
    const f = async (url: string, init?: { headers?: Record<string, string> }) => {
      seen.push({ url, headers: init?.headers ?? {} });
      return reply();
    };
    let s = await runUpdateCheck({ store, config: cfg, fetch: f, now: new Date("2026-12-05T10:00:00Z") });
    assert.equal(s.updateAvailable, true);
    assert.equal(s.latest?.version, "99.0.0");
    assert.equal(seen[0]!.url, OSS_RELEASES_URL);
    assert.deepEqual(Object.keys(seen[0]!.headers).sort(), ["accept", "user-agent", "x-github-api-version"]);
    assert.equal(seen[0]!.headers["user-agent"], "sightline-update-check");
    // Weekly: not due a day later; due after a week.
    assert.equal(updateCheckDue(cfg, s, new Date("2026-12-06T10:00:00Z")), false);
    assert.equal(updateCheckDue(cfg, s, new Date("2026-12-12T10:00:01Z")), true);
    // 304: keeps the cached release.
    reply = () => new Response(null, { status: 304 });
    s = await runUpdateCheck({ store, config: cfg, fetch: f, now: new Date("2026-12-12T11:00:00Z") });
    assert.equal(seen[1]!.headers["if-none-match"], 'W/"abc"');
    assert.equal(s.latest?.version, "99.0.0");
    assert.equal(s.error, undefined);
    // 404 (repo private / no release): recorded quietly, cached release kept, retried after a day.
    reply = () => new Response("Not Found", { status: 404 });
    s = await runUpdateCheck({ store, config: cfg, fetch: f, now: new Date("2026-12-13T11:00:00Z") });
    assert.match(s.error!, /no published release/);
    assert.equal(s.latest?.version, "99.0.0");
    assert.equal(updateCheckDue(cfg, s, new Date("2026-12-14T11:00:01Z")), true);
    // Network error: never throws.
    s = await runUpdateCheck({ store, config: cfg, fetch: async () => { throw new TypeError("fetch failed"); }, now: new Date("2026-12-15T11:00:00Z") });
    assert.equal(s.error, "fetch failed");
  });

  it("Community: an older or equal release is not an update", async () => {
    const store = new FilePlatformStore(null);
    const s = await runUpdateCheck({ store, config: updateConfig("community", {}), fetch: async () => Response.json(release(`v${VERSION}`)) });
    assert.equal(s.updateAvailable, false);
    assert.equal(updateStatus(updateConfig("community", {}), s, "0.0.1").updateAvailable, true);
  });

  it("Enterprise: verifies the signed manifest; unsigned or tampered manifests are ignored", async () => {
    const store = new FilePlatformStore(null);
    const key = testKey();
    const cfg = updateConfig("enterprise", { SIGHTLINE_UPDATE_URL: "https://updates.example.com/latest.jws" });
    let s = await runUpdateCheck({ store, config: cfg, keys: key.keys, fetch: async () => new Response(await key.sign(manifest("98.1.0"), MANIFEST_TYP)) });
    assert.equal(s.updateAvailable, true);
    assert.equal(s.latest?.image, "registry.example.com/sightline/enterprise");
    s = await runUpdateCheck({ store, config: cfg, keys: key.keys, fetch: async () => Response.json(manifest("99.0.0")) });
    assert.match(s.error!, /not a signed document/);
    assert.equal(s.latest?.version, "98.1.0");
    s = await runUpdateCheck({ store, config: cfg, keys: key.keys, fetch: async () => new Response(await testKey().sign(manifest("99.0.0"), MANIFEST_TYP)) });
    assert.match(s.error!, /bad signature/);
    s = await runUpdateCheck({ store, config: cfg, keys: key.keys, fetch: async () => new Response(await key.sign(manifest("99.0.0", "community"), MANIFEST_TYP)) });
    assert.match(s.error!, /community edition/);
    assert.equal(s.latest?.version, "98.1.0");
  });

  it("off: no request, no update shown", async () => {
    let called = false;
    const s = await runUpdateCheck({ store: new FilePlatformStore(null), config: updateConfig("community", { SIGHTLINE_UPDATE_CHECK: "off" }), fetch: async () => { called = true; return Response.json(release("v99.0.0")); } });
    assert.equal(called, false);
    assert.equal(s.updateAvailable, false);
    assert.equal(updateCheckDue(updateConfig("community", { SIGHTLINE_UPDATE_CHECK: "off" }), undefined, new Date()), false);
  });
});
