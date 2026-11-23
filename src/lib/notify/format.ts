/** Message bodies per channel kind, plus HMAC signing for generic webhooks. */
import { createHmac, timingSafeEqual } from "crypto";
import type { NotifyEvent } from "./types";

const ICON = { info: "ℹ️", warning: "⚠️", critical: "🚨" } as const;

/** Extra line for Slack/Teams/webhook report sends (incoming webhooks cannot attach files). */
function reportPdfHint(e: NotifyEvent): string[] {
  return e.type === "report.scheduled" ? ["PDF available in Sightline (Download PDF on the report)."] : [];
}

/** Slack mrkdwn needs &, <, > escaped. */
export const slackEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function slackPayload(e: NotifyEvent) {
  const lines = [...e.lines, ...reportPdfHint(e)].slice(0, 15);
  const body = [slackEscape(e.summary), ...lines.map((l) => `• ${slackEscape(l)}`)].join("\n");
  return {
    text: `${ICON[e.severity]} ${e.title}`,
    blocks: [
      { type: "header", text: { type: "plain_text", text: `${ICON[e.severity]} ${e.title}`.slice(0, 150) } },
      { type: "section", text: { type: "mrkdwn", text: body.slice(0, 2900) } },
      ...(e.link ? [{ type: "context", elements: [{ type: "mrkdwn", text: `<${e.link}|Open in Sightline>` }] }] : []),
    ],
  };
}

/** Teams: an Adaptive Card message (Workflows webhooks and legacy connectors accept it). */
export function teamsPayload(e: NotifyEvent) {
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            { type: "TextBlock", size: "Medium", weight: "Bolder", text: `${ICON[e.severity]} ${e.title}`, wrap: true },
            { type: "TextBlock", text: e.summary, wrap: true },
            ...[...e.lines, ...reportPdfHint(e)].slice(0, 15).map((l) => ({ type: "TextBlock", text: `• ${l}`, wrap: true, spacing: "Small" })),
          ],
          actions: e.link ? [{ type: "Action.OpenUrl", title: "Open in Sightline", url: e.link }] : [],
        },
      },
    ],
  };
}

const htmlEscape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function emailMessage(e: NotifyEvent) {
  const subject = `[Sightline] ${e.title}`.replace(/[\r\n]+/g, " ").slice(0, 200);
  const attachNote = e.attachments?.length ? ["", "A PDF of this report is attached."] : [];
  const text = [e.summary, "", ...e.lines.map((l) => `- ${l}`), ...attachNote, ...(e.link ? ["", e.link] : [])].join("\n");
  const html = `<h2>${htmlEscape(e.title)}</h2><p>${htmlEscape(e.summary)}</p><ul>${e.lines.map((l) => `<li>${htmlEscape(l)}</li>`).join("")}</ul>${e.attachments?.length ? "<p>A PDF of this report is attached.</p>" : ""}${e.link ? `<p><a href="${htmlEscape(e.link)}">Open in Sightline</a></p>` : ""}`;
  return { subject, text, html };
}

export function webhookPayload(e: NotifyEvent) {
  const lines = [...e.lines, ...reportPdfHint(e)];
  return { source: "sightline", version: 1, event: { type: e.type, key: e.key, title: e.title, summary: e.summary, lines, severity: e.severity, amount: e.amount, currency: e.currency, link: e.link, ...(e.data ? { data: e.data } : {}) } };
}

/**
 * Signature header for generic webhooks:
 *   X-Sightline-Timestamp: <unix seconds>
 *   X-Sightline-Signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>
 * Receivers should reject timestamps older than 5 minutes.
 */
export function signWebhook(secret: string, body: string, ts: number): string {
  return `v1=${createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex")}`;
}

export function verifyWebhookSignature(secret: string, body: string, ts: number, header: string, nowS = Math.floor(Date.now() / 1000), toleranceS = 300): boolean {
  if (!Number.isFinite(ts) || Math.abs(nowS - ts) > toleranceS) return false;
  const want = Buffer.from(signWebhook(secret, body, ts));
  const got = Buffer.from(header);
  return want.length === got.length && timingSafeEqual(want, got);
}
