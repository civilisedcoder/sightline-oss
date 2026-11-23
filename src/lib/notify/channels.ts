/** Channel validation, sealing and safe (masked) views. */
import { randomUUID } from "crypto";
import { isSealed, openSecret, sealSecret } from "@/lib/security/secret-box";
import { DEFAULT_NOTIFICATIONS, EVENT_TYPES, type Channel, type NotificationConfig, type RoutingRule } from "./types";
import { ConfigError } from "@/lib/platform/config-error";

export class NotifyConfigError extends ConfigError {}

const SLACK_RE = /^https:\/\/hooks\.slack\.com\/(services|workflows|triggers)\/[A-Za-z0-9/_-]{8,300}$/;
const TEAMS_HOST_RE = /(^|\.)(webhook\.office\.com|logic\.azure\.com|api\.powerplatform\.com|environment\.api\.powerplatform\.com)$/;
const EMAIL_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const PRIVATE_HOST_RE = /^(localhost|.*\.local|.*\.internal|metadata\.google\.internal|\d+\.\d+\.\d+\.\d+|\[.*\])$/i;

export function validateWebhookUrl(kind: "slack" | "teams" | "webhook", raw: string): string {
  const v = raw.trim();
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new NotifyConfigError("Webhook URL is not a valid URL");
  }
  if (u.protocol !== "https:") throw new NotifyConfigError("Webhook URL must use https");
  if (u.username || u.password) throw new NotifyConfigError("Webhook URL must not contain credentials");
  if (kind === "slack" && !SLACK_RE.test(v)) throw new NotifyConfigError("Slack URL must be a https://hooks.slack.com/… incoming webhook");
  if (kind === "teams" && !TEAMS_HOST_RE.test(u.hostname)) throw new NotifyConfigError("Teams URL must be a Teams Workflows/Power Automate or Office 365 connector webhook");
  if (kind === "webhook" && PRIVATE_HOST_RE.test(u.hostname)) throw new NotifyConfigError("Webhook host must be a public DNS name (no IPs, localhost or internal names)");
  return v;
}

/** Last few characters of the host+path so admins can tell webhooks apart. */
export function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.hostname}/…${url.slice(-4)}`;
  } catch {
    return "****";
  }
}

const purpose = (id: string, field: string) => `notify:${id}:${field}`;

export async function openField(channel: Channel, field: "url" | "signingSecret" | "smtpPassword"): Promise<string | undefined> {
  const v = field === "smtpPassword" ? channel.email?.smtp?.password : channel[field];
  if (!v) return undefined;
  return isSealed(v) ? (await openSecret(v, purpose(channel.id, field))).value : v;
}

function num(v: unknown, def: number, min: number, max: number, name: string): number {
  if (v === undefined || v === null || v === "") return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new NotifyConfigError(`${name} must be between ${min} and ${max}`);
  return n;
}

const UUID_RE = /^[0-9a-f-]{36}$/;
const SEVERITIES = ["low", "medium", "high"] as const;
export const MAX_RULES = 50;
export const MAX_CHANNELS = 25;

/**
 * Validate and seal one channel. On update, blank/omitted secret fields keep
 * the previous sealed value (same as Admin → Notifications). Create requires
 * every secret the kind needs. Used by the admin PUT merge and the public
 * channel write API / Terraform.
 */
export async function parseChannel(raw: unknown, prev?: Channel, opts: { id?: string } = {}): Promise<Channel> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new NotifyConfigError("Channel must be an object");
  const c = raw as Record<string, unknown>;
  const id = opts.id ?? (typeof c.id === "string" && /^[0-9a-f-]{36}$/.test(c.id) ? c.id : randomUUID());
  const kind = c.kind as Channel["kind"];
  if (!["slack", "teams", "email", "webhook"].includes(kind)) throw new NotifyConfigError("Channel kind must be slack, teams, email or webhook");
  const name = String(c.name ?? "").trim();
  if (!/^[\p{L}\p{N} #_.:()/&+-]{1,60}$/u.test(name)) throw new NotifyConfigError("Channel name is required (max 60 characters)");
  const ch: Channel = { id, name, kind, enabled: c.enabled !== false };
  if (kind !== "email") {
    // Sealed values only round-trip from the stored config (never accepted from clients for another channel).
    const url = typeof c.url === "string" && c.url.trim() && !isSealed(c.url) ? c.url : undefined;
    if (url) ch.url = await sealSecret(validateWebhookUrl(kind, url), purpose(id, "url"));
    else if (prev?.kind === kind && prev.url) ch.url = prev.url;
    else throw new NotifyConfigError(`${name}: webhook URL is required`);
    if (kind === "webhook") {
      const s = typeof c.signingSecret === "string" && c.signingSecret.trim() && !isSealed(c.signingSecret as string) ? (c.signingSecret as string).trim() : undefined;
      if (s && s.length < 16) throw new NotifyConfigError(`${name}: signing secret must be at least 16 characters`);
      ch.signingSecret = s ? await sealSecret(s, purpose(id, "signingSecret")) : prev?.signingSecret;
      if (!ch.signingSecret) throw new NotifyConfigError(`${name}: a signing secret is required for generic webhooks`);
    }
  } else {
    const e = (c.email ?? {}) as Record<string, unknown>;
    const to = (Array.isArray(e.to) ? e.to : String(e.to ?? "").split(",")).map((x) => String(x).trim()).filter(Boolean);
    if (!to.length || to.length > 20 || !to.every((x) => EMAIL_RE.test(x))) throw new NotifyConfigError(`${name}: 1–20 valid recipient addresses are required`);
    const from = String(e.from ?? "").trim();
    if (!EMAIL_RE.test(from.replace(/^.*<(.+)>$/, "$1"))) throw new NotifyConfigError(`${name}: a valid From address is required`);
    const transport = e.transport === "ses" ? "ses" : "smtp";
    ch.email = { transport, from, to };
    if (transport === "ses") {
      const region = String(e.sesRegion ?? "us-east-1");
      if (!/^[a-z]{2}(-gov)?-[a-z]+-\d$/.test(region)) throw new NotifyConfigError(`${name}: invalid SES region`);
      ch.email.sesRegion = region;
    } else {
      const s = (e.smtp ?? {}) as Record<string, unknown>;
      const host = String(s.host ?? "").trim();
      if (!/^[a-z0-9.-]{1,253}$/i.test(host)) throw new NotifyConfigError(`${name}: SMTP host is required`);
      const port = num(s.port, 587, 1, 65535, "SMTP port");
      const pw = typeof s.password === "string" && s.password && !isSealed(s.password) ? await sealSecret(s.password, purpose(id, "smtpPassword")) : prev?.email?.smtp?.password;
      ch.email.smtp = { host, port, secure: s.secure === true || port === 465, user: s.user ? String(s.user).slice(0, 256) : undefined, password: pw };
    }
  }
  return ch;
}

/** Public API / MCP / Terraform view: never returns URLs, signing secrets or SMTP passwords. */
export function publicChannel(c: Channel) {
  const out: {
    id: string;
    name: string;
    kind: Channel["kind"];
    enabled: boolean;
    email?: { transport: "smtp" | "ses"; from: string; to: string[]; sesRegion?: string; smtp?: { host: string; port: number; secure: boolean; user?: string } };
  } = { id: c.id, name: c.name, kind: c.kind, enabled: c.enabled };
  if (c.kind === "email" && c.email) {
    out.email = {
      transport: c.email.transport,
      from: c.email.from,
      to: [...c.email.to],
      ...(c.email.sesRegion ? { sesRegion: c.email.sesRegion } : {}),
      ...(c.email.smtp
        ? { smtp: { host: c.email.smtp.host, port: c.email.smtp.port, secure: c.email.smtp.secure, ...(c.email.smtp.user ? { user: c.email.smtp.user } : {}) } }
        : {}),
    };
  }
  return out;
}


/**
 * Validate one routing rule. Lenient mode (admin UI PUT) silently drops
 * unknown channel ids / severities, matching earlier behaviour. Strict mode
 * (public API / Terraform) rejects them instead, so a declared rule never
 * silently differs from what is stored.
 */
export function parseRoutingRule(raw: unknown, channelIds: Set<string>, opts: { strict?: boolean; id?: string } = {}): RoutingRule {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new NotifyConfigError("Rule must be an object");
  const x = raw as Record<string, unknown>;
  const event = x.event as RoutingRule["event"];
  if (!EVENT_TYPES.includes(event) || event === ("digest.weekly" as string)) throw new NotifyConfigError("Unknown rule event");
  const rawIds = (Array.isArray(x.channelIds) ? x.channelIds : []).map(String);
  if (opts.strict) {
    if (!Array.isArray(x.channelIds)) throw new NotifyConfigError("channelIds must be an array of channel ids");
    if (rawIds.length > 25) throw new NotifyConfigError("At most 25 channels per rule");
    const unknown = rawIds.filter((id) => !channelIds.has(id));
    if (unknown.length) throw new NotifyConfigError(`Unknown channel id(s): ${unknown.slice(0, 3).map((u) => u.slice(0, 40)).join(", ")}`);
  }
  const ids = [...new Set(rawIds.filter((id) => channelIds.has(id)))];
  if (!ids.length) throw new NotifyConfigError(`Rule for ${event} needs at least one existing channel`);
  let sev: RoutingRule["severities"];
  if (opts.strict && x.severities !== undefined && x.severities !== null && !Array.isArray(x.severities)) throw new NotifyConfigError("severities must be an array");
  if (Array.isArray(x.severities)) {
    if (opts.strict) {
      if (x.severities.some((s) => !SEVERITIES.includes(String(s) as (typeof SEVERITIES)[number]))) throw new NotifyConfigError("severities must be low, medium and/or high");
      if (x.severities.length && event !== "anomaly") throw new NotifyConfigError("severities only apply to anomaly rules");
    }
    const kept = SEVERITIES.filter((s) => (x.severities as unknown[]).map(String).includes(s));
    sev = kept.length ? [...kept] : undefined;
  }
  const id = opts.id ?? (typeof x.id === "string" && UUID_RE.test(x.id) ? x.id : randomUUID());
  return { id, event, channelIds: ids, minAmount: x.minAmount === undefined || x.minAmount === null || x.minAmount === "" ? undefined : num(x.minAmount, 0, 0, 1e9, "minAmount"), severities: sev };
}

/**
 * Merge an admin's PUT into the stored config. Secret fields left blank keep
 * the stored (sealed) value; new values are sealed before storage.
 */
export async function mergeNotificationConfig(raw: unknown, current: NotificationConfig = DEFAULT_NOTIFICATIONS): Promise<NotificationConfig> {
  if (!raw || typeof raw !== "object") throw new NotifyConfigError("Body must be an object");
  const r = raw as Record<string, unknown>;
  const rawChannels = Array.isArray(r.channels) ? r.channels : current.channels;
  if (rawChannels.length > MAX_CHANNELS) throw new NotifyConfigError(`At most ${MAX_CHANNELS} channels`);
  const channels: Channel[] = [];
  for (const c of rawChannels as Record<string, unknown>[]) {
    const id = typeof c.id === "string" && /^[0-9a-f-]{36}$/.test(c.id) ? c.id : undefined;
    const prev = id ? current.channels.find((x) => x.id === id) : undefined;
    channels.push(await parseChannel(c, prev, { id }));
  }
  const ids = new Set(channels.map((c) => c.id));
  const rawRules = Array.isArray(r.rules) ? r.rules : current.rules;
  if (rawRules.length > MAX_RULES) throw new NotifyConfigError(`At most ${MAX_RULES} rules`);
  const rules: RoutingRule[] = (rawRules as Record<string, unknown>[]).map((x) => parseRoutingRule(x, ids));
  const d = (r.digest ?? current.digest) as Record<string, unknown>;
  const digest = { enabled: d.enabled === true, weekday: num(d.weekday, 1, 1, 7, "Digest weekday"), channelIds: (Array.isArray(d.channelIds) ? d.channelIds : []).map(String).filter((id) => ids.has(id)) };
  if (digest.enabled && !digest.channelIds.length) throw new NotifyConfigError("The weekly digest needs at least one channel");
  return {
    channels,
    rules,
    digest,
    rateLimitPerHour: num(r.rateLimitPerHour ?? current.rateLimitPerHour, 20, 1, 1000, "rateLimitPerHour"),
    dedupeHours: num(r.dedupeHours ?? current.dedupeHours, 168, 1, 24 * 90, "dedupeHours"),
  };
}

/** API view: secrets replaced by masks / booleans. Decrypts URLs only to mask them. */
export async function publicNotificationView(cfg: NotificationConfig) {
  const channels = await Promise.all(
    cfg.channels.map(async (c) => {
      let urlMasked: string | undefined;
      try {
        const u = await openField(c, "url");
        urlMasked = u ? maskUrl(u) : undefined;
      } catch {
        urlMasked = "(cannot decrypt: check the encryption key)";
      }
      return {
        id: c.id,
        name: c.name,
        kind: c.kind,
        enabled: c.enabled,
        urlMasked,
        signingSecretSet: Boolean(c.signingSecret),
        email: c.email ? { ...c.email, smtp: c.email.smtp ? { ...c.email.smtp, password: undefined, passwordSet: Boolean(c.email.smtp.password) } : undefined } : undefined,
      };
    })
  );
  return { ...cfg, channels };
}
