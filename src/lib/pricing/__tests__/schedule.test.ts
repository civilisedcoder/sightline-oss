import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cronMatches, parseCron, previousFire } from "@/lib/pricing/cron";
import { pricingConfig, safeBaseUrl } from "@/lib/pricing/config";
import { pricingSyncDue, RETRY_AFTER_MS } from "@/lib/pricing/schedule";
import type { SyncRun } from "@/lib/pricing/store";

const run = (status: SyncRun["status"], at: string): SyncRun => ({ id: at, trigger: "schedule", startedAt: at, finishedAt: at, durationMs: 0, status, activeVersion: null, sources: [], bytes: 0, skus: 0, changes: { changed: 0, added: 0, sample: [] }, rejected: [] });

describe("pricing: schedule and settings", () => {
  it("parses 5-field cron (UTC) and finds the previous fire time", () => {
    const c = parseCron("17 3 * * 0")!;
    assert.ok(cronMatches(c, new Date("2026-12-06T03:17:00Z"))); // Sunday
    assert.ok(!cronMatches(c, new Date("2026-12-05T03:17:00Z")));
    assert.equal(previousFire(c, new Date("2026-12-09T12:00:00Z"))!.toISOString(), "2026-12-06T03:17:00.000Z");
    assert.ok(parseCron("*/15 0-6 1,15 * 1-5"));
    for (const bad of ["", "* * * *", "61 * * * *", "* 24 * * *", "a b c d e", "*/0 * * * *"]) assert.equal(parseCron(bad), null, bad);
  });

  it("defaults: on, weekly, bundled regions + AWS_REGION, default feed and AWS endpoint", () => {
    const c = pricingConfig({ AWS_REGION: "ap-south-1" });
    assert.equal(c.mode, "on");
    assert.equal(c.intervalHours, 168);
    assert.ok(c.regions.includes("ap-south-1") && c.regions.includes("us-east-1"));
    assert.ok(c.bedrockRegions.includes("us-west-2"));
    assert.equal(c.awsBaseUrl, "https://pricing.us-east-1.amazonaws.com");
    assert.match(c.feedUrl!, /^https:\/\/signalcost\.com\/sightline\/pricing\/llm-prices\.jws$/);
    assert.deepEqual(c.warnings, []);
  });

  it("settings: off / external, cron, interval, regions, mirror, feed off, guard thresholds, with warnings for bad values", () => {
    assert.equal(pricingConfig({ SIGHTLINE_PRICING_SYNC: "off" }).mode, "off");
    assert.equal(pricingConfig({ SIGHTLINE_PRICING_SYNC: "external" }).mode, "external");
    const c = pricingConfig({ SIGHTLINE_PRICING_SYNC_CRON: "0 4 * * 1", SIGHTLINE_PRICING_REGIONS: "eu-west-2,bogus", SIGHTLINE_PRICING_AWS_BASE_URL: "https://mirror.example.com/aws/", SIGHTLINE_PRICING_FEED_URL: "off", SIGHTLINE_PRICING_MAX_CHANGED_PCT: "40" });
    assert.equal(c.cronExpr, "0 4 * * 1");
    assert.deepEqual(c.regions, ["eu-west-2"]);
    assert.equal(c.awsBaseUrl, "https://mirror.example.com/aws");
    assert.equal(c.feedUrl, null);
    assert.equal(c.guards.maxChangedPct, 40);
    assert.match(c.warnings.join(), /bogus/);
    const w = pricingConfig({ SIGHTLINE_PRICING_SYNC_CRON: "nope", SIGHTLINE_PRICING_SYNC_INTERVAL_HOURS: "0", SIGHTLINE_PRICING_AWS_BASE_URL: "http://evil.example" });
    assert.equal(w.cron, undefined);
    assert.equal(w.intervalHours, 168);
    assert.equal(w.awsBaseUrl, "https://pricing.us-east-1.amazonaws.com");
    assert.equal(w.warnings.length, 3);
  });

  it("base URLs: https, or http only for loopback mirrors; no credentials", () => {
    assert.equal(safeBaseUrl("https://m.example.com/x/"), "https://m.example.com/x");
    assert.equal(safeBaseUrl("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
    assert.equal(safeBaseUrl("http://localhost:8080/p"), "http://localhost:8080/p");
    assert.equal(safeBaseUrl("http://mirror.internal"), null);
    assert.equal(safeBaseUrl("https://user:pw@m.example.com"), null);
    assert.equal(safeBaseUrl("file:///etc/passwd"), null);
  });

  it("due: never synced → due; weekly interval; failed → retry after 6 hours; off/external never", () => {
    const cfg = pricingConfig({});
    const now = new Date("2026-12-10T12:00:00Z");
    assert.equal(pricingSyncDue(cfg, [], now).due, true);
    assert.equal(pricingSyncDue(cfg, [run("ok", "2026-12-05T12:00:00Z")], now).due, false);
    assert.equal(pricingSyncDue(cfg, [run("ok", "2026-12-05T12:00:00Z")], now).nextAt, "2026-12-12T12:00:00.000Z");
    assert.equal(pricingSyncDue(cfg, [run("unchanged", "2026-12-03T11:00:00Z")], now).due, true);
    const failedAt = new Date(now.getTime() - RETRY_AFTER_MS + 60_000).toISOString();
    assert.equal(pricingSyncDue(cfg, [run("failed", failedAt), run("ok", "2026-12-09T12:00:00Z")], now).due, false);
    assert.equal(pricingSyncDue(cfg, [run("failed", "2026-12-10T05:00:00Z"), run("ok", "2026-12-09T12:00:00Z")], now).due, true);
    // A lost lock race doesn't count as an attempt.
    assert.equal(pricingSyncDue(cfg, [run("locked", "2026-12-10T11:00:00Z")], now).due, true);
    assert.equal(pricingSyncDue(pricingConfig({ SIGHTLINE_PRICING_SYNC: "off" }), [], now).due, false);
    assert.equal(pricingSyncDue(pricingConfig({ SIGHTLINE_PRICING_SYNC: "external" }), [], now).due, false);
  });

  it("due with cron: once per fire time", () => {
    const cfg = pricingConfig({ SIGHTLINE_PRICING_SYNC_CRON: "0 4 * * 1" }); // Mondays 04:00 UTC
    const now = new Date("2026-12-07T09:00:00Z"); // Monday
    assert.equal(pricingSyncDue(cfg, [run("ok", "2026-12-01T04:00:00Z")], now).due, true);
    assert.equal(pricingSyncDue(cfg, [run("ok", "2026-12-07T04:00:30Z")], now).due, false);
    assert.equal(pricingSyncDue(cfg, [run("ok", "2026-12-07T04:00:30Z")], now).nextAt, "2026-12-14T04:00:00.000Z");
  });
});
