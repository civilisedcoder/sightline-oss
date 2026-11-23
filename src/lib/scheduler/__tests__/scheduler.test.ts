import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { freshStores, req, cookieFor } from "@/lib/platform/__tests__/helpers";
import { mergeNotificationConfig } from "@/lib/notify/channels";
import { checkCronToken, consumeNonce, CRON_HEADER, signCronToken } from "../cron-token";
import { runAlerts, runDigest, type JobDeps } from "../jobs";

const SECRET = "cron-secret-0123456789abcdef0123456789";

describe("cron token", () => {
  it("accepts a fresh token for its job only", () => {
    const t = signCronToken(SECRET, "alerts", 1_800_000_000);
    assert.equal(checkCronToken(t, "alerts", SECRET, 1_800_000_010).ok, true);
    assert.deepEqual(checkCronToken(t, "scan", SECRET, 1_800_000_010), { ok: false, reason: "bad-signature" });
    assert.deepEqual(checkCronToken(t, "alerts", "x".repeat(40), 1_800_000_010), { ok: false, reason: "bad-signature" });
    assert.deepEqual(checkCronToken(t, "alerts", SECRET, 1_800_000_301), { ok: false, reason: "expired" });
    assert.deepEqual(checkCronToken("garbage", "alerts", SECRET), { ok: false, reason: "malformed" });
    assert.deepEqual(checkCronToken(t, "alerts", undefined), { ok: false, reason: "no-secret" });
  });
  it("nonces are single-use", async () => {
    const { platform } = freshStores();
    assert.equal(await consumeNonce("a".repeat(32), platform), true);
    assert.equal(await consumeNonce("a".repeat(32), platform), false);
  });
});

describe("cron endpoint", () => {
  it("503 without a secret, 401 for bad, replayed or session-only callers", async () => {
    freshStores();
    const { POST } = await import("@/app/api/cron/run/route");
    delete process.env.SIGHTLINE_CRON_SECRET;
    assert.equal((await POST(req("/api/cron/run?job=alerts", { method: "POST" }))).status, 503);
    process.env.SIGHTLINE_CRON_SECRET = SECRET;
    assert.equal((await POST(req("/api/cron/run?job=alerts", { method: "POST", cookie: await cookieFor("admin") }))).status, 401, "sessions don't count");
    assert.equal((await POST(req("/api/cron/run?job=nope", { method: "POST" }))).status, 400);
    const t = signCronToken(SECRET, "digest");
    assert.equal((await POST(req("/api/cron/run?job=digest", { method: "POST", headers: { [CRON_HEADER]: t } }))).status, 200);
    assert.equal((await POST(req("/api/cron/run?job=digest", { method: "POST", headers: { [CRON_HEADER]: t } }))).status, 401, "replay");
    delete process.env.SIGHTLINE_CRON_SECRET;
  });
});

describe("jobs", () => {
  async function deps(now: Date, sent: string[]): Promise<JobDeps> {
    const { platform, scan } = freshStores();
    const f = (async (url: string | URL, init?: RequestInit) => {
      sent.push(String(init?.body));
      return new Response("ok");
    }) as typeof fetch;
    const cfg = await mergeNotificationConfig({ channels: [{ name: "S", kind: "slack", url: "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX" }] }, undefined);
    await platform.putConfig("notifications", await mergeNotificationConfig({ rules: [{ event: "anomaly", channelIds: [cfg.channels[0]!.id] }], digest: { enabled: true, weekday: 1, channelIds: [cfg.channels[0]!.id] } }, cfg));
    return { scanStore: scan, platform, send: { fetch: f }, now, base: "https://s", anomalies: async () => ({ sightline: [{ id: "sl-x", source: "sightline", date: "2026-10-14", dimension: "service", group: "EC2", actual: 90, expected: 20, impact: 70, pct: 3.5, zScore: 9, severity: "medium", currency: "USD", drivers: [], explanation: "e" }], aws: [] }) as never };
  }
  it("alerts send once, then dedupe on the next run", async () => {
    const sent: string[] = [];
    const d = await deps(new Date("2026-10-15T10:00:00Z"), sent);
    assert.equal((await runAlerts(d)).sent, 1);
    assert.equal((await runAlerts(d)).deduped, 1);
    assert.equal(sent.length, 1);
  });
  it("digest only on its weekday", async () => {
    const sent: string[] = [];
    assert.ok("skipped" in (await runDigest(await deps(new Date("2026-10-15T08:00:00Z"), sent))));
    const r = await runDigest(await deps(new Date("2026-10-12T08:00:00Z"), sent));
    assert.equal((r as { sent: number }).sent, 1);
  });
});

describe("in-account scheduler templates", () => {
  it("the CloudFormation inline Lambda matches lambda/index.js", () => {
    const dir = "deploy/in-account/scheduler";
    const js = readFileSync(`${dir}/lambda/index.js`, "utf8").trim();
    const yaml = readFileSync(`${dir}/sightline-scheduler.yaml`, "utf8");
    const m = /ZipFile: \|\n((?: {10}.*\n|\n)+)/.exec(yaml);
    assert.ok(m, "ZipFile block present");
    const inline = m[1]!.split("\n").map((l) => l.slice(10)).join("\n").trim();
    assert.equal(inline, js);
    assert.ok(!/AdministratorAccess|"\*"\s*$/m.test(yaml));
  });
  it("all three templates schedule the iac job hourly", () => {
    const yaml = readFileSync("deploy/in-account/scheduler/sightline-scheduler.yaml", "utf8");
    assert.match(yaml, /IacScheduleRule:[\s\S]*?Input: '\{"job":"iac"\}'/);
    assert.match(yaml, /IacSchedule:\s+Type: String\s+Default: rate\(1 hour\)/);
    assert.match(readFileSync("deploy/in-account/scheduler/terraform/main.tf", "utf8"), /iac\s+= var\.iac_schedule/);
    assert.match(readFileSync("deploy/in-account/scheduler/terraform/variables.tf", "utf8"), /variable "iac_schedule"/);
  });
});
