import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { FilePlatformStore } from "@/lib/platform/store";
import { pricingConfig } from "@/lib/pricing/config";
import { runPricingSync } from "@/lib/pricing/sync";
import { acquireSyncLock, loadBooks, loadRuns, refreshActivePriceBook, releaseSyncLock, resetPriceRefreshForTests, restoreVersion } from "@/lib/pricing/store";
import { activeBedrockRows, activeFeedTable, activePriceBook, priceOf, pricingStamp, withPinnedPrices } from "@/lib/pricing/active";
import { BUNDLED_VERSION, bundledPrices } from "@/lib/pricing/bundled";
import { FEED_TYP } from "@/lib/pricing/signed";
import { ec2HourlyPrice } from "@/lib/billing/ec2-prices";
import { BEDROCK_LLM_PRICES, anthropicApiPrices } from "@/lib/llm-prices";
import { ANTHROPIC_API_PRICES } from "@/lib/llm-prices";
import { BASE, defaultOffers, fakeFetch, scalePrices, testKey } from "./helpers";

const FEED_URL = "https://feed.test/llm-prices.jws";
const cfg = (over: Record<string, string> = {}) =>
  pricingConfig({ SIGHTLINE_PRICING_REGIONS: "eu-west-2", SIGHTLINE_PRICING_BEDROCK_REGIONS: "us-east-1", SIGHTLINE_PRICING_AWS_BASE_URL: BASE, SIGHTLINE_PRICING_FEED_URL: FEED_URL, ...over });
const feedDoc = (version: string, factor = 1) => ({
  schema: 1,
  kind: "sightline-price-feed",
  version,
  issuedAt: "2026-12-05T10:00:00Z",
  tables: { anthropic: { ...ANTHROPIC_API_PRICES, version: `feed-${version}`, models: ANTHROPIC_API_PRICES.models.map((m) => ({ ...m, inputPer1M: m.inputPer1M * factor })) } },
});
let clock = Date.parse("2026-12-05T12:00:00Z");
const now = () => new Date((clock += 1000));

describe("pricing: sync, storage, rollback and lookups", () => {
  beforeEach(() => resetPriceRefreshForTests());
  afterEach(() => resetPriceRefreshForTests());

  it("first sync streams every offer, verifies the feed and activates a version", async () => {
    const store = new FilePlatformStore(null);
    const key = testKey();
    const feed = await key.sign(feedDoc("2026-12-05.1", 1.1), FEED_TYP);
    const { f, calls } = fakeFetch(defaultOffers(), { [FEED_URL]: () => new Response(feed) });
    const run = await runPricingSync({ store, config: cfg(), fetch: f, now, trigger: "cli", bundled: {}, bundledBedrock: [], feedKeys: key.keys });
    assert.equal(run.status, "ok", JSON.stringify(run.sources.filter((s) => s.error)));
    assert.ok(run.activated);
    assert.equal(run.rejected.length, 0);
    assert.equal(run.sources.filter((s) => s.status === "ok").length, 7); // 5 AWS offers + Bedrock + feed
    assert.ok(calls.some((u) => u.endsWith("/AmazonEC2/20261201000000/eu-west-2/index.csv")));
    const ec2 = run.sources.find((s) => s.id === "aws-ec2")!;
    assert.equal(ec2.sourceVersion, "20261201000000"); // the published version in the region index (and URL)
    assert.equal(ec2.publishedAt, "2026-12-03T19:01:39Z");
    assert.match(ec2.checksum!, /^[0-9a-f]{64}$/);
    // Active immediately in this process.
    assert.equal(activePriceBook()?.version, run.activated);
    assert.equal(priceOf("aws:ec2:eu-west-2:m5.large"), 0.111);
    assert.equal(ec2HourlyPrice("eu-west-2", "m5.large"), 0.111);
    assert.deepEqual(pricingStamp(), { version: run.activated, source: "synced", asOf: "2026-12-04" });
    assert.equal(activeFeedTable("anthropic")?.version, "feed-2026-12-05.1");
    assert.equal(anthropicApiPrices().version, "feed-2026-12-05.1");
    const runs = await loadRuns(store);
    assert.equal(runs[0]!.id, run.id);
  });

  it("an unchanged publication is not downloaded again and creates no new version", async () => {
    const store = new FilePlatformStore(null);
    const { f } = fakeFetch(defaultOffers());
    const c = cfg({ SIGHTLINE_PRICING_FEED_URL: "off" });
    const first = await runPricingSync({ store, config: c, fetch: f, now, trigger: "cli", bundled: {}, bundledBedrock: [] });
    assert.equal(first.status, "ok");
    const second = fakeFetch(defaultOffers());
    const run = await runPricingSync({ store, config: c, fetch: second.f, now, trigger: "schedule", bundled: {}, bundledBedrock: [] });
    assert.equal(run.status, "unchanged");
    assert.equal(run.activated, undefined);
    assert.equal(run.bytes, 0);
    assert.ok(second.calls.every((u) => u.endsWith("region_index.json")), second.calls.join("\n"));
    assert.ok(run.sources.every((s) => s.status === "unchanged"));
    assert.equal((await loadBooks(store)).length, 1);
    assert.equal(priceOf("aws:ec2:eu-west-2:m5.large"), 0.111);
  });

  it("a source that fails the guards is rejected and keeps its last good prices; others still update", async () => {
    const store = new FilePlatformStore(null);
    const c = cfg({ SIGHTLINE_PRICING_FEED_URL: "off" });
    await runPricingSync({ store, config: c, fetch: fakeFetch(defaultOffers()).f, now, trigger: "cli", bundled: {}, bundledBedrock: [] });
    const offers = defaultOffers("20261208000000");
    offers.AmazonEC2!["eu-west-2"]!.body = scalePrices(offers.AmazonEC2!["eu-west-2"]!.body, 100);
    offers.AmazonEKS!["eu-west-2"]!.body = scalePrices(offers.AmazonEKS!["eu-west-2"]!.body, 1.1);
    const run = await runPricingSync({ store, config: c, fetch: fakeFetch(offers).f, now, trigger: "schedule", bundled: {}, bundledBedrock: [] });
    assert.equal(run.status, "partial");
    const ec2 = run.sources.find((s) => s.id === "aws-ec2")!;
    assert.equal(ec2.status, "rejected");
    assert.match(ec2.error!, /10x/);
    assert.deepEqual(run.rejected.map((r) => r.source), ["aws-ec2 eu-west-2"]);
    assert.equal(priceOf("aws:ec2:eu-west-2:m5.large"), 0.111); // kept
    assert.equal(priceOf("aws:svc:eu-west-2:eksClusterPerHour"), 0.11); // moved 10%: accepted
    assert.equal(run.changes.changed, 2);
  });

  it("required SKUs: a publication missing prices the bundled tables have is rejected", async () => {
    const store = new FilePlatformStore(null);
    const run = await runPricingSync({ store, config: cfg({ SIGHTLINE_PRICING_FEED_URL: "off" }), fetch: fakeFetch(defaultOffers()).f, now, trigger: "cli" });
    // The EC2 fixture covers m5.large only; the bundled eu-west-2 table has many more types.
    const ec2 = run.sources.find((s) => s.id === "aws-ec2")!;
    assert.equal(ec2.status, "rejected");
    assert.match(ec2.error!, /required SKU/);
    assert.equal(priceOf("aws:ec2:eu-west-2:c5.large"), bundledPrices()["aws:ec2:eu-west-2:c5.large"]);
  });

  it("network failures are recorded per source and never throw; with no data the run fails", async () => {
    const store = new FilePlatformStore(null);
    const f = async () => {
      throw new TypeError("fetch failed");
    };
    const run = await runPricingSync({ store, config: cfg(), fetch: f, now, trigger: "schedule", bundled: {}, bundledBedrock: [] });
    assert.equal(run.status, "failed");
    assert.ok(run.sources.every((s) => s.status === "error"));
    assert.equal(activePriceBook(), null);
    assert.equal(pricingStamp().version, BUNDLED_VERSION);
    assert.equal((await loadRuns(store))[0]!.status, "failed");
  });

  it("the feed: unsigned, wrongly signed or older versions are refused", async () => {
    const store = new FilePlatformStore(null);
    const key = testKey();
    const c = cfg();
    const send = (body: string) => fakeFetch(defaultOffers(), { [FEED_URL]: () => new Response(body) }).f;
    let run = await runPricingSync({ store, config: c, fetch: send(JSON.stringify(feedDoc("2026-12-05.1"))), now, trigger: "cli", bundled: {}, bundledBedrock: [], feedKeys: key.keys });
    assert.match(run.sources.find((s) => s.id === "feed-llm")!.error!, /not a signed document/);
    run = await runPricingSync({ store, config: c, fetch: send(await testKey().sign(feedDoc("2026-12-05.1"), FEED_TYP)), now, trigger: "cli", bundled: {}, bundledBedrock: [], feedKeys: key.keys });
    assert.match(run.sources.find((s) => s.id === "feed-llm")!.error!, /bad signature/);
    run = await runPricingSync({ store, config: c, fetch: send(await key.sign(feedDoc("2026-12-05.2"), FEED_TYP)), now, trigger: "cli", bundled: {}, bundledBedrock: [], feedKeys: key.keys });
    assert.equal(run.sources.find((s) => s.id === "feed-llm")!.status, "ok");
    run = await runPricingSync({ store, config: c, fetch: send(await key.sign(feedDoc("2026-12-05.1"), FEED_TYP)), now, trigger: "cli", bundled: {}, bundledBedrock: [], feedKeys: key.keys });
    assert.match(run.sources.find((s) => s.id === "feed-llm")!.error!, /older than the active/);
    assert.equal(activeFeedTable("anthropic")?.version, "feed-2026-12-05.2");
    run = await runPricingSync({ store, config: c, fetch: send(await key.sign(feedDoc("2026-12-06.1", 50), FEED_TYP)), now, trigger: "cli", bundled: {}, bundledBedrock: [], feedKeys: key.keys });
    assert.equal(run.sources.find((s) => s.id === "feed-llm")!.status, "rejected");
    assert.equal(activeFeedTable("anthropic")?.version, "feed-2026-12-05.2");
  });

  it("rollback: restore an older version or the bundled prices; another process picks it up", async () => {
    const store = new FilePlatformStore(null);
    const c = cfg({ SIGHTLINE_PRICING_FEED_URL: "off" });
    const a = await runPricingSync({ store, config: c, fetch: fakeFetch(defaultOffers()).f, now, trigger: "cli", bundled: {}, bundledBedrock: [] });
    const offers = defaultOffers("20261208000000");
    offers.AmazonEKS!["eu-west-2"]!.body = scalePrices(offers.AmazonEKS!["eu-west-2"]!.body, 1.2);
    const b = await runPricingSync({ store, config: c, fetch: fakeFetch(offers).f, now, trigger: "cli", bundled: {}, bundledBedrock: [] });
    assert.notEqual(a.activated, b.activated);
    assert.equal(priceOf("aws:svc:eu-west-2:eksClusterPerHour"), 0.12);
    await restoreVersion(store, a.activated!, now());
    assert.equal(priceOf("aws:svc:eu-west-2:eksClusterPerHour"), 0.1);
    assert.ok(activePriceBook()?.restoredAt);
    await assert.rejects(restoreVersion(store, "2020-01-01T00-00-00Z.deadbeef", now()), /Unknown price version/);
    await restoreVersion(store, null, now());
    assert.equal(activePriceBook(), null);
    assert.equal(priceOf("aws:svc:eu-west-2:eksClusterPerHour"), bundledPrices()["aws:svc:eu-west-2:eksClusterPerHour"]);
    // Another replica: its in-memory book is stale until refresh reads the pointer.
    await restoreVersion(store, b.activated!, now());
    resetPriceRefreshForTests();
    assert.equal(activePriceBook(), null);
    await refreshActivePriceBook(store);
    assert.equal(activePriceBook()?.version, b.activated);
  });

  it("lookups: synced price first, then bundled; scans pin one version", async () => {
    const store = new FilePlatformStore(null);
    await runPricingSync({ store, config: cfg({ SIGHTLINE_PRICING_FEED_URL: "off" }), fetch: fakeFetch(defaultOffers()).f, now, trigger: "cli", bundled: {}, bundledBedrock: [] });
    // Synced key.
    assert.equal(priceOf("aws:ebs:eu-west-2:gp3"), 0.0928);
    // Not in the sync (other region): bundled.
    assert.equal(priceOf("aws:ec2:us-east-1:m5.large"), bundledPrices()["aws:ec2:us-east-1:m5.large"]);
    assert.equal(priceOf("aws:ec2:eu-west-2:nope.large"), undefined);
    // Bedrock: synced rows replace bundled rows for the same model and region only.
    const rows = activeBedrockRows(BEDROCK_LLM_PRICES.models);
    const haikuUse1 = rows.filter((r) => r.model === "Claude 3 Haiku" && r.regions.includes("us-east-1"));
    assert.equal(haikuUse1.length, 1);
    assert.ok(rows.some((r) => r.model === "Claude 3 Haiku" && r.regions.some((x) => x !== "us-east-1")), "bundled rows for other regions stay");
    // Pinning: a swap during a scan waits until the scan finishes.
    const v = activePriceBook()!.version;
    await withPinnedPrices(async (stamp) => {
      assert.equal(stamp.version, v);
      await restoreVersion(store, null, now());
      assert.equal(activePriceBook()?.version, v);
      assert.equal(priceOf("aws:ebs:eu-west-2:gp3"), 0.0928);
    });
    assert.equal(activePriceBook(), null);
  });

  it("sync lease: one holder at a time, released or expired", async () => {
    const store = new FilePlatformStore(null);
    assert.equal(await acquireSyncLock(store, "a", 60_000, 1000), true);
    assert.equal(await acquireSyncLock(store, "b", 60_000, 2000), false);
    assert.equal(await acquireSyncLock(store, "b", 60_000, 62_000), true); // expired
    await releaseSyncLock(store, "a"); // not the holder: no effect
    assert.equal(await acquireSyncLock(store, "c", 60_000, 63_000), false);
    await releaseSyncLock(store, "b");
    assert.equal(await acquireSyncLock(store, "c", 60_000, 63_000), true);
    // A sync while another holds the lease records nothing and reports locked.
    const run = await runPricingSync({ store, config: cfg(), fetch: fakeFetch(defaultOffers()).f, now: () => new Date(64_000), trigger: "schedule", bundled: {}, bundledBedrock: [] });
    assert.equal(run.status, "locked");
    assert.deepEqual(await loadRuns(store), []);
  });

  it("off: does nothing", async () => {
    const store = new FilePlatformStore(null);
    const { f, calls } = fakeFetch(defaultOffers());
    const run = await runPricingSync({ store, config: cfg({ SIGHTLINE_PRICING_SYNC: "off" }), fetch: f, now, trigger: "manual" });
    assert.equal(run.status, "disabled");
    assert.equal(calls.length, 0);
  });
});
