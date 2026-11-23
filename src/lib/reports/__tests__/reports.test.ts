import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { freshStores } from "@/lib/platform/__tests__/helpers";
import { mergeNotificationConfig } from "@/lib/notify/channels";
import { runnerFor } from "@/lib/allocation/service";
import { runJob } from "@/lib/scheduler/jobs";
import { dueToday, parseReport, reportQuery, resolveRange } from "../reports";
import { runScheduledReports } from "../send";
import { deleteReport, listDashboards, saveDashboard, saveReport } from "../store";

const demoRun = runnerFor({ demo: true } as never);

describe("report ranges and schedules", () => {
  const now = new Date("2026-10-15T08:00:00Z");
  it("resolves relative ranges (end exclusive)", () => {
    assert.deepEqual(resolveRange({ kind: "last-days", days: 7 }, now), { start: "2026-10-09", end: "2026-10-16" });
    assert.deepEqual(resolveRange({ kind: "month-to-date" }, now), { start: "2026-10-01", end: "2026-10-16" });
    assert.deepEqual(resolveRange({ kind: "last-month" }, now), { start: "2026-09-01", end: "2026-10-01" });
    assert.deepEqual(resolveRange({ kind: "month-to-date" }, new Date("2026-10-01T01:00:00Z")), { start: "2026-10-01", end: "2026-10-02" });
  });
  it("dueToday returns a dedupe period", () => {
    assert.equal(dueToday({ frequency: "weekly", weekday: 4, channelIds: [] }, now), "2026-10-15");
    assert.equal(dueToday({ frequency: "weekly", weekday: 1, channelIds: [] }, now), null);
    assert.equal(dueToday({ frequency: "monthly", dayOfMonth: 15, channelIds: [] }, now), "2026-10");
  });
  it("params are allow-listed and validated by the explorer parser", () => {
    const ok = parseReport({ name: "R", params: "groupBy=service&groupBy2=region&metric=amortized&filter.service=AmazonEC2", range: { kind: "last-days", days: 30 } }, "t", new Set());
    const q = reportQuery(ok, now);
    assert.equal(q.groupBy2, "region");
    assert.equal(q.metric, "amortized");
    assert.equal(parseReport({ name: "R", params: "groupBy=service&start=2020-01-01&demo=1", range: { kind: "last-days", days: 30 } }, "t", new Set()).params, "groupBy=service", "dates and demo are dropped");
    assert.throws(() => parseReport({ name: "R", params: "groupBy=service&x=1", range: { kind: "last-days", days: 30 } }, "t", new Set()), /Unsupported/);
    assert.throws(() => parseReport({ name: "R", params: "groupBy=nope", range: { kind: "last-days", days: 30 } }, "t", new Set()));
    assert.throws(() => parseReport({ name: "R", params: "groupBy=service", range: { kind: "last-days", days: 30 }, schedule: { frequency: "weekly", channelIds: ["ch-unknown"] } }, "t", new Set()), /channel/);
  });
});

describe("scheduled report sends", () => {
  async function setup() {
    const { platform, scan } = freshStores();
    const cfg = await mergeNotificationConfig({ channels: [{ name: "S", kind: "slack", url: "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX" }] }, undefined);
    await platform.putConfig("notifications", cfg);
    const ch = cfg.channels[0]!.id;
    const rep = await saveReport({ name: "EC2 weekly", params: "groupBy=service&metric=net_amortized", range: { kind: "last-days", days: 7 }, schedule: { frequency: "weekly", weekday: 4, channelIds: [ch] } }, "t", undefined, platform);
    const sent: string[] = [];
    const f = (async (_u: string | URL, init?: RequestInit) => {
      sent.push(String(init?.body));
      return new Response("ok");
    }) as typeof fetch;
    return { platform, scan, rep, sent, f };
  }
  it("sends when due, once per period, only to the schedule's channels", async () => {
    const { platform, sent, f } = await setup();
    const now = new Date("2026-10-15T09:00:00Z");
    const a = await runScheduledReports({ run: demoRun, store: platform, send: { fetch: f }, now, base: "https://s" });
    assert.equal(a.reports, 1);
    assert.equal(a.sent, 1);
    assert.match(sent[0]!, /EC2 weekly/);
    const b = await runScheduledReports({ run: demoRun, store: platform, send: { fetch: f }, now, base: "https://s" });
    assert.equal(b.deduped, 1);
    const c = await runScheduledReports({ run: demoRun, store: platform, send: { fetch: f }, now: new Date("2026-10-16T09:00:00Z"), base: "https://s" });
    assert.equal(c.reports, 0, "not due on Friday");
    assert.equal(sent.length, 1);
  });
  it("the digest cron job runs scheduled reports", async () => {
    const { platform, scan, sent, f } = await setup();
    const r = await runJob("digest", { scanStore: scan, platform, send: { fetch: f }, now: new Date("2026-10-15T09:00:00Z"), base: "https://s", costs: demoRun });
    assert.equal((r as { reports?: { sent: number } }).reports?.sent, 1);
    assert.equal(sent.length, 1);
  });
  it("deleting a report removes it from dashboards", async () => {
    const { platform, rep } = await setup();
    const d = await saveDashboard({ name: "D", widgets: [{ kind: "report", reportId: rep.id }] }, "t", undefined, platform);
    assert.equal(d.widgets.length, 1);
    await assert.rejects(() => saveDashboard({ name: "D", widgets: [{ kind: "report", reportId: "nope" }] }, "t", undefined, platform));
    await deleteReport(rep.id, platform);
    assert.equal((await listDashboards(platform))[0]!.widgets.length, 0);
  });
});
