export type ChannelKind = "slack" | "teams" | "email" | "webhook";
export type EventType = "anomaly" | "budget.threshold" | "budget.forecast-over" | "budget.over" | "opportunity.high-value" | "iac.pr-opened" | "iac.pr-merged" | "iac.pr-closed" | "iac.saving-verified" | "digest.weekly" | "report.scheduled" | "test";
export const EVENT_TYPES: readonly EventType[] = ["anomaly", "budget.threshold", "budget.forecast-over", "budget.over", "opportunity.high-value", "iac.pr-opened", "iac.pr-merged", "iac.pr-closed", "iac.saving-verified", "digest.weekly"];

export interface EmailSettings {
  transport: "smtp" | "ses";
  from: string;
  to: string[];
  smtp?: { host: string; port: number; secure: boolean; user?: string; /** sealed */ password?: string };
  sesRegion?: string;
}

export interface Channel {
  id: string;
  name: string;
  kind: ChannelKind;
  enabled: boolean;
  /** Slack / Teams / webhook URL, sealed (Slack and Teams URLs embed a credential). */
  url?: string;
  /** Generic webhook HMAC signing secret, sealed. */
  signingSecret?: string;
  email?: EmailSettings;
}

export interface RoutingRule {
  id: string;
  event: Exclude<EventType, "test" | "digest.weekly" | "report.scheduled">;
  channelIds: string[];
  /** anomaly: minimum excess per day; opportunity: minimum monthly saving. */
  minAmount?: number;
  /** anomaly: only these severities (default all). */
  severities?: ("low" | "medium" | "high")[];
}

export interface NotificationConfig {
  channels: Channel[];
  rules: RoutingRule[];
  digest: { enabled: boolean; weekday: number; channelIds: string[] };
  /** Max messages per channel per rolling hour (excess suppressed and audited). */
  rateLimitPerHour: number;
  /** Same event to the same channel is not re-sent within this window. */
  dedupeHours: number;
}

export const DEFAULT_NOTIFICATIONS: NotificationConfig = {
  channels: [],
  rules: [],
  digest: { enabled: false, weekday: 1, channelIds: [] },
  rateLimitPerHour: 20,
  dedupeHours: 168,
};

export interface NotifyEvent {
  type: EventType;
  /** Dedupe key, stable for "the same thing" (e.g. anomaly id, budget+month+status). */
  key: string;
  title: string;
  summary: string;
  lines: string[];
  severity: "info" | "warning" | "critical";
  /** Comparable figure for rule thresholds (anomaly excess/day, opportunity saving/month). */
  amount?: number;
  anomalySeverity?: "low" | "medium" | "high";
  currency?: string;
  link?: string;
  /** Structured fields for generic webhooks (e.g. PR status). */
  data?: Record<string, unknown>;
  /** Explicit destinations (scheduled reports); bypasses routing rules. */
  channelIds?: string[];
  /** Binary attachments for email channels only (Slack/Teams/webhooks ignore). */
  attachments?: { filename: string; contentType: string; content: Buffer | Uint8Array }[];
}
