import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runnerFor } from "@/lib/allocation/service";
import { mergeNotificationConfig } from "@/lib/notify/channels";
import { deliver, type Mail } from "@/lib/notify/send";
import { emailMessage, slackPayload, teamsPayload, webhookPayload } from "@/lib/notify/format";
import { freshStores } from "@/lib/platform/__tests__/helpers";
import { MAX_SCHEDULED_PDF_BYTES, scheduledPdfFilename, type PdfAttachResult } from "../pdf-attach";
import { parseReport } from "../reports";
import { sendReport } from "../send";
import { saveReport } from "../store";

const demoRun = runnerFor({ demo: true } as never);
const tinyPdf = Buffer.from("%PDF-1.4\n% tiny scheduled fixture\n");

describe("scheduledPdfFilename", () => {
  it("sanitises to ASCII Sightline-<slug>-report.pdf and caps length", () => {
    assert.equal(scheduledPdfFilename("EC2 Weekly"), "Sightline-ec2-weekly-report.pdf");
    assert.equal(scheduledPdfFilename("  $$$  "), "Sightline-report.pdf");
    assert.equal(scheduledPdfFilename(""), "Sightline-report.pdf");
    assert.equal(scheduledPdfFilename("Café & Costs — Q3"), "Sightline-cafe-costs-q3-report.pdf");
    const name = scheduledPdfFilename("A".repeat(200));
    assert.ok(name.length <= "Sightline-".length + 48 + "-report.pdf".length);
    assert.match(name, /^Sightline-[a-z0-9-]+-report\.pdf$/);
    assert.ok(!/[^\x20-\x7E]/.test(name));
  });
});

describe("scheduled report PDF attachments", () => {
  async function emailSetup(over: { attachPdf?: boolean; ses?: boolean } = {}) {
    const { platform } = freshStores();
    const channel = over.ses
      ? { name: "Email", kind: "email" as const, email: { transport: "ses" as const, from: "sightline@example.com", to: "a@example.com", sesRegion: "eu-west-1" } }
      : {
          name: "Email",
          kind: "email" as const,
          email: { transport: "smtp" as const, from: "sightline@example.com", to: "a@example.com", smtp: { host: "smtp.example.com", port: 587, user: "u", password: "pw-secret" } },
        };
    const cfg = await mergeNotificationConfig({ channels: [channel] });
    await platform.putConfig("notifications", cfg);
    const schedule = {
      frequency: "weekly" as const,
      weekday: 4,
      channelIds: [cfg.channels[0]!.id],
      ...(over.attachPdf === false ? { attachPdf: false as const } : {}),
    };
    const rep = await saveReport({ name: "EC2 Weekly", params: "groupBy=service", range: { kind: "last-days", days: 7 }, schedule }, "t", undefined, platform);
    return { platform, rep };
  }

  it("attaches a PDF to SMTP mail for scheduled send and Send now", async () => {
    const { platform, rep } = await emailSetup();
    const mails: Mail[] = [];
    const send = { fetch: (async () => new Response("ok")) as typeof fetch, sendSmtp: async (_smtp: unknown, mail: Mail) => void mails.push(mail) };
    const now = new Date("2026-10-15T09:00:00Z");
    const s = await sendReport(rep, { run: demoRun, store: platform, send, now, base: "https://s", key: `report:${rep.id}:2026-10-15` });
    assert.equal(s.sent, 1);
    assert.equal(mails.length, 1);
    const att = mails[0]!.attachments![0]!;
    assert.equal(att.filename, "Sightline-ec2-weekly-report.pdf");
    assert.equal(att.contentType, "application/pdf");
    assert.ok(att.content.length > 100);
    assert.equal(Buffer.from(att.content).subarray(0, 5).toString(), "%PDF-");
    assert.match(mails[0]!.text, /PDF of this report is attached/);
    assert.match(mails[0]!.html, /PDF of this report is attached/);

    mails.length = 0;
    const manual = await sendReport(rep, {
      run: demoRun,
      store: platform,
      send,
      now: new Date("2026-10-15T10:00:00Z"),
      base: "https://s",
      key: `report:${rep.id}:manual:2026-10-15T10:00:00.000Z`,
      actor: { sub: "user-1", via: "session" },
    });
    assert.equal(manual.sent, 1);
    assert.equal(mails[0]!.attachments?.length, 1);

    const audit = await platform.listAudit({ limit: 50 });
    assert.ok(audit.filter((e) => e.action === "export.pdf" && (e.details as { via?: string } | undefined)?.via === "scheduled").length >= 2);
  });

  it("SES path receives Mail.attachments (Simple.Attachments via defaultSes)", async () => {
    const { platform, rep } = await emailSetup({ ses: true });
    const mails: Mail[] = [];
    const send = {
      fetch: (async () => new Response("ok")) as typeof fetch,
      sendSes: async (region: string, mail: Mail) => {
        assert.equal(region, "eu-west-1");
        mails.push(mail);
      },
    };
    const s = await sendReport(rep, { run: demoRun, store: platform, send, now: new Date("2026-10-15T09:00:00Z"), base: "https://s", key: `report:${rep.id}:ses` });
    assert.equal(s.sent, 1);
    assert.equal(mails[0]!.attachments?.[0]?.contentType, "application/pdf");

    const cfg = await mergeNotificationConfig({ channels: [{ name: "E", kind: "email", email: { transport: "ses", from: "a@b.c", to: "c@d.e", sesRegion: "us-east-1" } }] });
    let saw = false;
    await deliver(
      cfg.channels[0]!,
      {
        type: "report.scheduled",
        key: "k",
        title: "T",
        summary: "S",
        lines: [],
        severity: "info",
        attachments: [{ filename: "Sightline-x-report.pdf", contentType: "application/pdf", content: tinyPdf }],
      },
      {
        fetch: (async () => new Response("ok")) as typeof fetch,
        sendSes: async (_r, mail) => {
          saw = true;
          assert.equal(mail.attachments?.length, 1);
          assert.equal(mail.attachments![0]!.filename, "Sightline-x-report.pdf");
        },
      }
    );
    assert.ok(saw);
  });

  it("non-email channels get no attachment and a PDF hint line", async () => {
    const { platform } = freshStores();
    const cfg = await mergeNotificationConfig({
      channels: [
        { name: "S", kind: "slack", url: "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX" },
        { name: "T", kind: "teams", url: "https://prod-00.westeurope.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?sig=TEAMSSECRET" },
        { name: "W", kind: "webhook", url: "https://hooks.example.com/sightline", signingSecret: "signing-secret-0123456789" },
      ],
    });
    await platform.putConfig("notifications", cfg);
    const rep = await saveReport(
      { name: "R", params: "groupBy=service", range: { kind: "last-days", days: 7 }, schedule: { frequency: "weekly", weekday: 4, channelIds: cfg.channels.map((c) => c.id) } },
      "t",
      undefined,
      platform
    );
    const bodies: string[] = [];
    const send = {
      fetch: (async (_u: string | URL, init?: RequestInit) => {
        bodies.push(String(init?.body));
        return new Response("ok");
      }) as typeof fetch,
    };
    const s = await sendReport(rep, { run: demoRun, store: platform, send, now: new Date("2026-10-15T09:00:00Z"), base: "https://s", key: `report:${rep.id}:slack` });
    assert.equal(s.sent, 3);
    for (const b of bodies) {
      assert.match(b, /PDF available in Sightline/);
      assert.ok(!b.includes("%PDF"), "no binary in webhook JSON");
    }
    const anomaly = { type: "anomaly" as const, key: "a", title: "A", summary: "S", lines: ["x"], severity: "warning" as const };
    assert.doesNotMatch(JSON.stringify(slackPayload(anomaly)), /PDF available/);
    assert.doesNotMatch(JSON.stringify(teamsPayload(anomaly)), /PDF available/);
    assert.doesNotMatch(JSON.stringify(webhookPayload(anomaly).event.lines), /PDF available/);
  });

  it("PDF generation failure still sends the text email", async () => {
    const { platform, rep } = await emailSetup();
    const mails: Mail[] = [];
    const buildPdf = async (): Promise<PdfAttachResult> => ({ ok: false, reason: "error" });
    const s = await sendReport(rep, {
      run: demoRun,
      store: platform,
      send: { fetch: (async () => new Response("ok")) as typeof fetch, sendSmtp: async (_s, mail) => void mails.push(mail) },
      now: new Date("2026-10-15T09:00:00Z"),
      base: "https://s",
      key: `report:${rep.id}:fail`,
      buildPdf,
    });
    assert.equal(s.sent, 1);
    assert.equal(mails[0]!.attachments, undefined);
    assert.doesNotMatch(mails[0]!.text, /PDF of this report is attached/);
    assert.match(mails[0]!.text, /total/);
  });

  it("oversized PDF is skipped with a note; attachPdf false skips entirely", async () => {
    const { platform, rep } = await emailSetup();
    const mails: Mail[] = [];
    const buildPdf = async (): Promise<PdfAttachResult> => ({ ok: false, reason: "too-large", bytes: MAX_SCHEDULED_PDF_BYTES + 1 });
    const s = await sendReport(rep, {
      run: demoRun,
      store: platform,
      send: { fetch: (async () => new Response("ok")) as typeof fetch, sendSmtp: async (_s, mail) => void mails.push(mail) },
      now: new Date("2026-10-15T09:00:00Z"),
      base: "https://s",
      key: `report:${rep.id}:big`,
      buildPdf,
    });
    assert.equal(s.sent, 1);
    assert.equal(mails[0]!.attachments, undefined);
    assert.match(mails[0]!.text, /PDF was too large to attach/);
    assert.doesNotMatch(mails[0]!.text, /A PDF of this report is attached/);
    assert.equal(MAX_SCHEDULED_PDF_BYTES, 8 * 1024 * 1024);

    const off = await emailSetup({ attachPdf: false });
    mails.length = 0;
    let built = 0;
    await sendReport(off.rep, {
      run: demoRun,
      store: off.platform,
      send: { fetch: (async () => new Response("ok")) as typeof fetch, sendSmtp: async (_s, mail) => void mails.push(mail) },
      now: new Date("2026-10-15T09:00:00Z"),
      base: "https://s",
      key: `report:${off.rep.id}:off`,
      buildPdf: async () => {
        built++;
        return { ok: true, attachment: { filename: "x.pdf", contentType: "application/pdf", content: tinyPdf } };
      },
    });
    assert.equal(built, 0);
    assert.equal(mails[0]!.attachments, undefined);
    assert.equal(off.rep.schedule?.attachPdf, false);
  });

  it("parseReport accepts attachPdf false", () => {
    const channels = new Set(["ch1"]);
    const rep = parseReport(
      { name: "R", params: "groupBy=service", range: { kind: "last-days", days: 7 }, schedule: { frequency: "weekly", weekday: 1, channelIds: ["ch1"], attachPdf: false } },
      "t",
      channels
    );
    assert.equal(rep.schedule?.attachPdf, false);
    const on = parseReport(
      { name: "R", params: "groupBy=service", range: { kind: "last-days", days: 7 }, schedule: { frequency: "weekly", weekday: 1, channelIds: ["ch1"] } },
      "t",
      channels
    );
    assert.equal(on.schedule?.attachPdf, undefined);
    assert.throws(
      () =>
        parseReport(
          { name: "R", params: "groupBy=service", range: { kind: "last-days", days: 7 }, schedule: { frequency: "weekly", weekday: 1, channelIds: ["ch1"], attachPdf: "yes" } },
          "t",
          channels
        ),
      /attachPdf/
    );
  });

  it("emailMessage notes an attached PDF only when attachments are present", () => {
    const base = { type: "report.scheduled" as const, key: "k", title: "T", summary: "S", lines: ["a"], severity: "info" as const, link: "https://s" };
    assert.doesNotMatch(emailMessage(base).text, /attached/);
    assert.match(emailMessage({ ...base, attachments: [{ filename: "x.pdf", contentType: "application/pdf", content: tinyPdf }] }).text, /attached/);
  });
});
