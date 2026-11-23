/** Deliver one event to one channel. Errors never include URLs or secrets. */
import type { Channel, NotifyEvent } from "./types";
import { openField } from "./channels";
import { emailMessage, signWebhook, slackPayload, teamsPayload, webhookPayload } from "./format";
import { awsConfig } from "@/lib/aws/endpoint";

export interface MailAttachment {
  filename: string;
  contentType: string;
  content: Buffer | Uint8Array;
}

export interface Mail {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  attachments?: MailAttachment[];
}

export interface SendDeps {
  fetch: typeof fetch;
  /** SMTP/SES senders (injected in tests). */
  sendSmtp?: (smtp: NonNullable<NonNullable<Channel["email"]>["smtp"]> & { password?: string }, mail: Mail) => Promise<void>;
  sendSes?: (region: string, mail: Mail) => Promise<void>;
  nowS?: () => number;
}

export class DeliveryError extends Error {}

async function post(deps: SendDeps, url: string, body: string, headers: Record<string, string> = {}) {
  let res: Response;
  try {
    res = await deps.fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body, redirect: "error", signal: AbortSignal.timeout(10000) });
  } catch (err) {
    throw new DeliveryError(`Network error (${err instanceof Error ? err.name : "error"})`);
  }
  if (!res.ok) throw new DeliveryError(`Endpoint returned HTTP ${res.status}`);
}

export async function defaultSmtp(smtp: NonNullable<NonNullable<Channel["email"]>["smtp"]> & { password?: string }, mail: Mail) {
  const nodemailer = await import("nodemailer");
  const t = nodemailer.createTransport({ host: smtp.host, port: smtp.port, secure: smtp.secure, requireTLS: !smtp.secure, auth: smtp.user ? { user: smtp.user, pass: smtp.password ?? "" } : undefined, connectionTimeout: 10000 });
  await t.sendMail({
    from: mail.from,
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    attachments: mail.attachments?.map((a) => ({
      filename: a.filename,
      content: Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content),
      contentType: a.contentType,
    })),
  });
}

/**
 * SES Simple content. When attachments are present, they go on Simple.Attachments
 * (SESv2 supports this natively; no hand-rolled Raw MIME required).
 */
export async function defaultSes(region: string, mail: Mail) {
  const { SESv2Client, SendEmailCommand } = await import("@aws-sdk/client-sesv2");
  const simple: {
    Subject: { Data: string };
    Body: { Text: { Data: string }; Html: { Data: string } };
    Attachments?: { FileName: string; ContentType: string; RawContent: Uint8Array; ContentDisposition: "ATTACHMENT" }[];
  } = {
    Subject: { Data: mail.subject },
    Body: { Text: { Data: mail.text }, Html: { Data: mail.html } },
  };
  if (mail.attachments?.length) {
    simple.Attachments = mail.attachments.map((a) => ({
      FileName: a.filename,
      ContentType: a.contentType,
      RawContent: a.content instanceof Uint8Array ? a.content : new Uint8Array(a.content),
      ContentDisposition: "ATTACHMENT" as const,
    }));
  }
  await new SESv2Client(awsConfig({ region })).send(
    new SendEmailCommand({
      FromEmailAddress: mail.from,
      Destination: { ToAddresses: mail.to },
      Content: { Simple: simple },
    })
  );
}

export async function deliver(channel: Channel, e: NotifyEvent, deps: SendDeps): Promise<void> {
  switch (channel.kind) {
    case "slack":
      return post(deps, (await openField(channel, "url"))!, JSON.stringify(slackPayload(e)));
    case "teams":
      return post(deps, (await openField(channel, "url"))!, JSON.stringify(teamsPayload(e)));
    case "webhook": {
      const body = JSON.stringify(webhookPayload(e));
      const ts = deps.nowS ? deps.nowS() : Math.floor(Date.now() / 1000);
      const secret = (await openField(channel, "signingSecret"))!;
      return post(deps, (await openField(channel, "url"))!, body, { "x-sightline-timestamp": String(ts), "x-sightline-signature": signWebhook(secret, body, ts), "x-sightline-event": e.type });
    }
    case "email": {
      const em = channel.email!;
      const m = emailMessage(e);
      const mail: Mail = {
        from: em.from,
        to: em.to,
        ...m,
        ...(e.attachments?.length ? { attachments: e.attachments } : {}),
      };
      try {
        if (em.transport === "ses") await (deps.sendSes ?? defaultSes)(em.sesRegion ?? "us-east-1", mail);
        else await (deps.sendSmtp ?? defaultSmtp)({ ...em.smtp!, password: await openField(channel, "smtpPassword") }, mail);
      } catch (err) {
        throw new DeliveryError(`Email delivery failed (${err instanceof Error ? err.name : "error"})`);
      }
      return;
    }
  }
}
