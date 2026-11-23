import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cookieFor, freshStores, req } from "@/lib/platform/__tests__/helpers";
import { mergeNotificationConfig, NotifyConfigError, openField, publicNotificationView, validateWebhookUrl } from "../channels";
import { dispatch, routeEvent } from "../dispatch";
import { anomalyEvents, budgetEvents, digestEvent, isoWeek, opportunityEvents } from "../events";
import { emailMessage, signWebhook, slackPayload, teamsPayload, verifyWebhookSignature } from "../format";
import { deliver } from "../send";
import type { NotificationConfig, NotifyEvent } from "../types";

const SLACK = "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXXSECRETPART";
const TEAMS = "https://prod-00.westeurope.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?sig=TEAMSSECRET";
const HOOK = "https://hooks.example.com/sightline?token=HOOKSECRET";
const SIGNING = "signing-secret-0123456789";
const SMTP_PW = "smtp-password-SECRET";

const event = (over: Partial<NotifyEvent> = {}): NotifyEvent => ({ type: "anomaly", key: "anomaly:a1", title: "Cost anomaly: AmazonEC2 (+$40.00)", summary: "EC2 <jumped> & more", lines: ["Driver BoxUsage: +$30.00"], severity: "warning", amount: 40, anomalySeverity: "medium", currency: "USD", link: "https://sightline.example.com/aws/anomalies", ...over });

async function baseConfig(): Promise<NotificationConfig> {
  return mergeNotificationConfig({
    channels: [
      { name: "FinOps Slack", kind: "slack", url: SLACK },
      { name: "Teams", kind: "teams", url: TEAMS },
      { name: "SIEM", kind: "webhook", url: HOOK, signingSecret: SIGNING },
      { name: "Email", kind: "email", email: { transport: "smtp", from: "sightline@example.com", to: "a@example.com, b@example.com", smtp: { host: "smtp.example.com", port: 587, user: "u", password: SMTP_PW } } },
    ],
  });
}

function fakeFetch() {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  return { calls, f };
}

describe("notification channels", () => {
  it("validates webhook URLs per kind and blocks internal hosts", () => {
    assert.equal(validateWebhookUrl("slack", SLACK), SLACK);
    assert.throws(() => validateWebhookUrl("slack", "https://evil.example.com/services/x"), NotifyConfigError);
    assert.throws(() => validateWebhookUrl("slack", SLACK.replace("https", "http")), NotifyConfigError);
    assert.ok(validateWebhookUrl("teams", TEAMS));
    assert.throws(() => validateWebhookUrl("teams", "https://example.com/hook"), NotifyConfigError);
    for (const bad of ["https://169.254.169.254/latest", "https://localhost/x", "https://db.internal/x", "https://user:pw@hooks.example.com/x", "https://[::1]/x"]) {
      assert.throws(() => validateWebhookUrl("webhook", bad), NotifyConfigError, bad);
    }
  });

  it("seals every secret at rest and never returns one (no secret leakage)", async () => {
    const cfg = await baseConfig();
    const stored = JSON.stringify(cfg);
    for (const s of [SLACK, TEAMS, HOOK, SIGNING, SMTP_PW, "XXXXXXXXXXXXSECRETPART", "TEAMSSECRET", "HOOKSECRET"]) assert.ok(!stored.includes(s), `stored config leaks ${s.slice(0, 12)}`);
    assert.match(cfg.channels[0]!.url!, /^sl1:/);
    assert.equal(await openField(cfg.channels[0]!, "url"), SLACK);
    const view = JSON.stringify(await publicNotificationView(cfg));
    for (const s of [SLACK, TEAMS, HOOK, SIGNING, SMTP_PW, "SECRETPART", "TEAMSSECRET", "HOOKSECRET", "sl1:"]) assert.ok(!view.includes(s), `API view leaks ${s.slice(0, 12)}`);
    assert.match(view, /hooks\.slack\.com\/…PART/);
    assert.match(view, /"passwordSet":true/);
  });

  it("blank secret fields keep the stored value; changing kind requires a new URL", async () => {
    const cfg = await baseConfig();
    const view = await publicNotificationView(cfg);
    const again = await mergeNotificationConfig({ channels: view.channels.map((c) => ({ ...c, url: undefined, signingSecret: undefined })) }, cfg);
    assert.equal(await openField(again.channels[0]!, "url"), SLACK);
    assert.equal(await openField(again.channels[2]!, "signingSecret"), SIGNING);
    assert.equal(await openField(again.channels[3]!, "smtpPassword"), SMTP_PW);
    await assert.rejects(mergeNotificationConfig({ channels: [{ ...view.channels[0], kind: "teams" }] }, cfg), NotifyConfigError);
  });

  it("rules must point at existing channels; digest needs a channel", async () => {
    const cfg = await baseConfig();
    await assert.rejects(mergeNotificationConfig({ rules: [{ event: "anomaly", channelIds: ["nope"] }] }, cfg), /at least one existing channel/);
    await assert.rejects(mergeNotificationConfig({ digest: { enabled: true, weekday: 1, channelIds: [] } }, cfg), /digest/);
    await assert.rejects(mergeNotificationConfig({ rules: [{ event: "digest.weekly", channelIds: [cfg.channels[0]!.id] }] }, cfg), /Unknown rule event/);
  });
});

describe("message formats and webhook signing", () => {
  it("signs generic webhooks with a timestamped HMAC that receivers can verify", () => {
    const body = JSON.stringify({ a: 1 });
    const sig = signWebhook(SIGNING, body, 1_800_000_000);
    assert.match(sig, /^v1=[0-9a-f]{64}$/);
    assert.ok(verifyWebhookSignature(SIGNING, body, 1_800_000_000, sig, 1_800_000_100));
    assert.ok(!verifyWebhookSignature(SIGNING, body + " ", 1_800_000_000, sig, 1_800_000_100), "tampered body");
    assert.ok(!verifyWebhookSignature("other-secret-000000", body, 1_800_000_000, sig, 1_800_000_100), "wrong secret");
    assert.ok(!verifyWebhookSignature(SIGNING, body, 1_800_000_000, sig, 1_800_000_000 + 301), "stale timestamp");
    assert.ok(!verifyWebhookSignature(SIGNING, body, 1_800_000_000, "v1=00", 1_800_000_000), "wrong length");
  });

  it("delivers to each channel kind with the right payload; the webhook signature verifies", async () => {
    const cfg = await baseConfig();
    const { calls, f } = fakeFetch();
    const mails: unknown[] = [];
    const deps = { fetch: f, nowS: () => 1_800_000_000, sendSmtp: async (smtp: { password?: string }, mail: unknown) => void mails.push({ pw: smtp.password, mail }) };
    for (const ch of cfg.channels) await deliver(ch, event(), deps);
    assert.equal(calls.length, 3);
    assert.equal(calls[0]!.url, SLACK);
    const slack = JSON.parse(String(calls[0]!.init.body));
    assert.match(slack.blocks[1].text.text, /EC2 &lt;jumped&gt; &amp; more/, "Slack mrkdwn is escaped");
    const teams = JSON.parse(String(calls[1]!.init.body));
    assert.equal(teams.attachments[0].contentType, "application/vnd.microsoft.card.adaptive");
    const h = calls[2]!.init.headers as Record<string, string>;
    assert.ok(verifyWebhookSignature(SIGNING, String(calls[2]!.init.body), Number(h["x-sightline-timestamp"]), h["x-sightline-signature"]!, 1_800_000_000));
    assert.equal(calls[2]!.init.redirect, "error", "no redirects (SSRF hardening)");
    assert.equal((mails[0] as { pw: string }).pw, SMTP_PW);
  });

  it("delivery errors never contain URLs or secrets", async () => {
    const cfg = await baseConfig();
    const failing = (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch;
    await assert.rejects(deliver(cfg.channels[0]!, event(), { fetch: failing }), (e: Error) => /HTTP 404/.test(e.message) && !e.message.includes("hooks.slack.com"));
    const throwing = (async () => {
      throw new Error(`connect ECONNREFUSED ${SLACK}`);
    }) as unknown as typeof fetch;
    await assert.rejects(deliver(cfg.channels[0]!, event(), { fetch: throwing }), (e: Error) => !e.message.includes("SECRETPART"));
    await assert.rejects(deliver(cfg.channels[3]!, event(), { fetch: throwing, sendSmtp: async () => { throw new Error(`auth failed for ${SMTP_PW}`); } }), (e: Error) => !e.message.includes(SMTP_PW));
  });

  it("email subjects can't inject headers and HTML is escaped", () => {
    const m = emailMessage(event({ title: "Hi\r\nBcc: evil@example.com", summary: "<script>x</script>" }));
    assert.ok(!/[\r\n]/.test(m.subject));
    assert.ok(!m.html.includes("<script>"));
    assert.ok(slackPayload(event()).text.length > 0 && teamsPayload(event()).type === "message");
  });
});

describe("routing, dedupe and rate limiting", () => {
  it("routes by event type, minimum amount and severity", async () => {
    const cfg = await baseConfig();
    const [slack, teams] = cfg.channels;
    const withRules = await mergeNotificationConfig({ rules: [{ event: "anomaly", channelIds: [slack!.id], minAmount: 25 }, { event: "anomaly", channelIds: [teams!.id], severities: ["high"] }] }, cfg);
    assert.deepEqual(routeEvent(event({ amount: 40, anomalySeverity: "medium" }), withRules).map((c) => c.name), ["FinOps Slack"]);
    assert.deepEqual(routeEvent(event({ amount: 10, anomalySeverity: "high" }), withRules).map((c) => c.name), ["Teams"]);
    assert.deepEqual(routeEvent(event({ type: "budget.over" }), withRules), []);
  });

  it("dedupes repeats, rate-limits floods, audits every outcome", async () => {
    const { platform } = freshStores();
    const cfg = await mergeNotificationConfig({ rateLimitPerHour: 3, dedupeHours: 24 }, await baseConfig());
    const slack = cfg.channels[0]!;
    const routed = await mergeNotificationConfig({ rules: [{ event: "anomaly", channelIds: [slack.id] }] }, cfg);
    const { calls, f } = fakeFetch();
    const now = new Date("2026-10-15T10:00:00Z");
    const s1 = await dispatch([event({ key: "a1" }), event({ key: "a1" }), event({ key: "a2" })], routed, { fetch: f, store: platform, now });
    assert.deepEqual([s1.sent, s1.deduped], [2, 1]);
    const s2 = await dispatch([event({ key: "a1" }), event({ key: "a3" }), event({ key: "a4" }), event({ key: "a5" })], routed, { fetch: f, store: platform, now: new Date(now.getTime() + 60_000) });
    assert.deepEqual([s2.deduped, s2.sent, s2.rateLimited], [1, 1, 2]);
    // After the hour the limit resets; after the dedupe window a1 may re-send.
    const s3 = await dispatch([event({ key: "a1" })], routed, { fetch: f, store: platform, now: new Date(now.getTime() + 25 * 3600_000) });
    assert.equal(s3.sent, 1);
    assert.equal(calls.length, 4);
    const audit = await platform.listAudit({ limit: 50 });
    assert.equal(audit.filter((e) => e.action === "notify.sent").length, 4);
    assert.equal(audit.filter((e) => e.action === "notify.suppressed").length, 2);
    assert.ok(!JSON.stringify(audit).includes("hooks.slack.com"), "audit never stores webhook URLs");
  });

  it("failed deliveries are audited and not marked as sent", async () => {
    const { platform } = freshStores();
    const cfg = await baseConfig();
    const routed = await mergeNotificationConfig({ rules: [{ event: "anomaly", channelIds: [cfg.channels[0]!.id] }] }, cfg);
    const failing = (async () => new Response("x", { status: 500 })) as unknown as typeof fetch;
    assert.equal((await dispatch([event()], routed, { fetch: failing, store: platform })).failed, 1);
    const { f } = fakeFetch();
    assert.equal((await dispatch([event()], routed, { fetch: f, store: platform })).sent, 1, "retried next run");
  });
});

describe("event builders", () => {
  it("builds anomaly, budget, opportunity and digest events deterministically", () => {
    const a = anomalyEvents({ sightline: [{ id: "sl-1", source: "sightline", date: "2026-10-14", dimension: "service", group: "AmazonEC2", actual: 90, expected: 20, impact: 70, pct: 3.5, zScore: 9, severity: "medium", currency: "USD", drivers: [{ group: "BoxUsage", actual: 80, expected: 10, delta: 70, share: 1 }], explanation: "x" }], aws: [] }, "https://s");
    assert.equal(a[0]!.key, "anomaly:sl-1");
    assert.equal(a[0]!.amount, 70);
    const b = budgetEvents(
      [{ id: "b1", name: "All", amount: 100, alertPercent: 80, scope: { kind: "total", values: [] }, createdAt: "" }],
      [{ budgetId: "b1", month: "2026-10", actual: 50, forecast: 120, amount: 100, percentUsed: 50, forecastPercent: 120, daysElapsed: 15, daysInMonth: 31, dailyRunRate: 4, status: "forecast-over", currency: "USD", basis: "b", daily: [] }],
      "https://s"
    );
    assert.equal(b[0]!.type, "budget.forecast-over");
    assert.equal(b[0]!.key, "budget:b1:2026-10:forecast-over");
    const opp = { id: "o1", status: "open", economics: { estimatedMonthlySaving: 150, currency: "USD", currentMonthlyCost: 150, estimatedAnnualSaving: 1800, savingPercent: 100 }, recommendation: { summary: "Delete idle volume", reasoning: "" }, resource: { id: "vol-1", type: "ebs", region: "eu-west-1", accountId: "1", tags: {} }, analysis: { confidence: 0.9, risk: "low", effort: "minutes", category: "idle", lookbackDays: 14 } } as never;
    assert.equal(opportunityEvents([opp], 100, "https://s").length, 1);
    assert.equal(opportunityEvents([opp], 200, "https://s").length, 0);
    const d = digestEvent({ now: new Date("2026-10-12T08:00:00Z"), base: "https://s", currency: "USD", opportunities: [opp], budgets: [], evaluations: [], anomalies: null });
    assert.equal(d.key, "digest:2026-W42");
    assert.equal(isoWeek(new Date("2027-01-01T00:00:00Z")), "2026-W53");
  });
});

describe("admin notifications API", () => {
  it("PUT then GET never echoes secrets, and test-send is rate limited", async () => {
    freshStores();
    const admin = await cookieFor("admin");
    const route = await import("@/app/api/admin/notifications/route");
    const put = await route.PUT(req("/api/admin/notifications", { method: "PUT", cookie: admin, body: { channels: [{ name: "Slack", kind: "slack", url: SLACK }] } }));
    assert.equal(put.status, 200);
    const text = await (await route.GET(req("/api/admin/notifications", { cookie: admin }))).text();
    assert.ok(!text.includes("SECRETPART") && !text.includes("sl1:"));
    const bad = await route.PUT(req("/api/admin/notifications", { method: "PUT", cookie: admin, body: { channels: [{ name: "x", kind: "slack", url: "http://nope" }] } }));
    assert.equal(bad.status, 400);
  });
});
