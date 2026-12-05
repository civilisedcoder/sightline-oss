import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { FEED_TYP, MANIFEST_TYP, SignatureError, verifySigned } from "@/lib/pricing/signed";
import { compareFeedVersions, parseFeed, verifyFeed } from "@/lib/pricing/feed";
import { FEED_PUBLIC_KEYS, feedPublicKeys } from "@/lib/pricing/feed-keys";
import { SchemaError } from "@/lib/pricing/validate";
import { ANTHROPIC_API_PRICES } from "@/lib/llm-prices";
import { testKey } from "./helpers";

const feed = (over: Record<string, unknown> = {}) => ({ schema: 1, kind: "sightline-price-feed", version: "2026-12-05.1", issuedAt: "2026-12-05T10:00:00Z", tables: { anthropic: ANTHROPIC_API_PRICES }, ...over });

describe("pricing: signed feed and manifests", () => {
  it("verifies a good feed and returns the key id", async () => {
    const k = testKey();
    const f = await verifyFeed(await k.sign(feed(), FEED_TYP), k.keys);
    assert.equal(f.version, "2026-12-05.1");
    assert.equal(f.keyId, "test-key");
    assert.ok(f.tables.anthropic!.models.length > 0);
  });

  it("rejects tampered payloads, wrong type, unknown key, other algorithms and unsigned text", async () => {
    const k = testKey();
    const good = await k.sign(feed(), FEED_TYP);
    const [h, p, s] = good.split(".");
    const evil = Buffer.from(JSON.stringify(feed({ version: "2026-12-06.1" }))).toString("base64url");
    await assert.rejects(verifySigned(`${h}.${evil}.${s}`, FEED_TYP, k.keys), /bad signature/);
    await assert.rejects(verifySigned(`${h}.${p}.${s!.slice(0, -4)}AAAA`, FEED_TYP, k.keys), SignatureError);
    await assert.rejects(verifySigned(good, MANIFEST_TYP, k.keys), /wrong document type/);
    await assert.rejects(verifySigned(good, FEED_TYP, testKey("other").keys), /unknown signing key/);
    // Same kid, different key: signature fails.
    await assert.rejects(verifySigned(good, FEED_TYP, testKey("test-key").keys), /bad signature/);
    const none = `${Buffer.from(JSON.stringify({ alg: "none", typ: FEED_TYP, kid: "test-key" })).toString("base64url")}.${p}.`;
    await assert.rejects(verifySigned(none, FEED_TYP, k.keys), SignatureError);
    const hs = `${Buffer.from(JSON.stringify({ alg: "HS256", typ: FEED_TYP, kid: "test-key" })).toString("base64url")}.${p}.${s}`;
    await assert.rejects(verifySigned(hs, FEED_TYP, k.keys), /unsupported algorithm/);
    await assert.rejects(verifySigned(JSON.stringify(feed()), FEED_TYP, k.keys), /not a signed document/);
    // Inherited object keys are not key ids.
    const proto = `${Buffer.from(JSON.stringify({ alg: "EdDSA", typ: FEED_TYP, kid: "constructor" })).toString("base64url")}.${p}.${s}`;
    await assert.rejects(verifySigned(proto, FEED_TYP, k.keys), /unknown signing key/);
  });

  it("signed but invalid feeds are rejected by the schema", async () => {
    const k = testKey();
    await assert.rejects(verifyFeed(await k.sign(feed({ schema: 2 }), FEED_TYP), k.keys), SchemaError);
    await assert.rejects(verifyFeed(await k.sign(feed({ version: "latest" }), FEED_TYP), k.keys), SchemaError);
    await assert.rejects(verifyFeed(await k.sign(feed({ tables: { anthropic: { ...ANTHROPIC_API_PRICES, models: [] } } }), FEED_TYP), k.keys), SchemaError);
    await assert.rejects(verifyFeed(await k.sign(feed({ tables: { anthropic: { ...ANTHROPIC_API_PRICES, source: "http://insecure.example" } } }), FEED_TYP), k.keys), SchemaError);
    const bad = { ...ANTHROPIC_API_PRICES, models: [{ ...ANTHROPIC_API_PRICES.models[0]!, inputPer1M: -1 }] };
    await assert.rejects(verifyFeed(await k.sign(feed({ tables: { anthropic: bad } }), FEED_TYP), k.keys), SchemaError);
    assert.throws(() => parseFeed("{"), SchemaError);
  });

  it("orders feed versions by date then sequence", () => {
    assert.ok(compareFeedVersions("2026-12-05.2", "2026-12-05.10") < 0);
    assert.ok(compareFeedVersions("2026-12-06.1", "2026-12-05.9") > 0);
    assert.equal(compareFeedVersions("2026-12-05.1", "2026-12-05.1"), 0);
  });

  it("the committed feed verifies with the embedded public key", async () => {
    const fs = await import("node:fs");
    const jws = fs.readFileSync("pricing/feed/llm-prices.jws", "utf8");
    const f = await verifyFeed(jws, FEED_PUBLIC_KEYS);
    const src = parseFeed(fs.readFileSync("pricing/feed/llm-prices.json", "utf8"));
    assert.equal(f.version, src.version, "pricing/feed/llm-prices.jws is stale: npm run pricing:sign -- feed --key … --kid …");
    assert.deepEqual(f.tables, src.tables);
  });

  it("the committed feed is signed with the production key, and production builds never trust the dev key", async () => {
    const fs = await import("node:fs");
    const jws = fs.readFileSync("pricing/feed/llm-prices.jws", "utf8").trim();
    const header = JSON.parse(Buffer.from(jws.split(".")[0], "base64url").toString());
    assert.equal(header.kid, "spf-prod-2026-12");
    assert.deepEqual(Object.keys(feedPublicKeys("production")), ["spf-prod-2026-12"]);
    assert.ok("spf-dev-2026-12" in feedPublicKeys("test"));
    // Verifies with production keys alone.
    await verifyFeed(jws, feedPublicKeys("production"));
  });
});
