/**
 * Routing, dedupe and rate limiting. State (last-sent per event+channel and a
 * per-channel send log) lives in the platform store under "notify-state".
 */
import { audit } from "@/lib/platform/audit";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { deliver, type SendDeps } from "./send";
import type { Channel, NotificationConfig, NotifyEvent } from "./types";

interface NotifyState {
  sent: Record<string, string>;
  log: Record<string, string[]>;
}

export interface DispatchSummary {
  sent: number;
  failed: number;
  deduped: number;
  rateLimited: number;
  unrouted: number;
}

/** Channels an event goes to under the config's rules. */
export function routeEvent(e: NotifyEvent, cfg: NotificationConfig): Channel[] {
  const ids = new Set<string>();
  if (e.channelIds) return cfg.channels.filter((c) => c.enabled && e.channelIds!.includes(c.id));
  if (e.type === "digest.weekly") cfg.digest.channelIds.forEach((id) => ids.add(id));
  for (const r of cfg.rules) {
    if (r.event !== e.type) continue;
    if (r.minAmount !== undefined && (e.amount ?? 0) < r.minAmount) continue;
    if (r.severities && e.anomalySeverity && !r.severities.includes(e.anomalySeverity)) continue;
    r.channelIds.forEach((id) => ids.add(id));
  }
  return cfg.channels.filter((c) => c.enabled && ids.has(c.id));
}

export async function dispatch(
  events: NotifyEvent[],
  cfg: NotificationConfig,
  deps: SendDeps & { store?: PlatformStore; now?: Date; actor?: { sub: string; via?: string } }
): Promise<DispatchSummary> {
  const store = deps.store ?? getPlatformStore();
  const now = deps.now ?? new Date();
  const t = now.getTime();
  const actor = deps.actor ?? { sub: "scheduler", via: "cron" };
  const state = (await store.getConfig<NotifyState>("notify-state")) ?? { sent: {}, log: {} };
  const out: DispatchSummary = { sent: 0, failed: 0, deduped: 0, rateLimited: 0, unrouted: 0 };
  const dedupeMs = cfg.dedupeHours * 3600_000;
  for (const e of events) {
    const channels = routeEvent(e, cfg);
    if (!channels.length) {
      out.unrouted++;
      continue;
    }
    for (const ch of channels) {
      const k = `${e.key}|${ch.id}`;
      const last = state.sent[k];
      if (last && t - Date.parse(last) < dedupeMs) {
        out.deduped++;
        continue;
      }
      const recent = (state.log[ch.id] ?? []).filter((x) => t - Date.parse(x) < 3600_000);
      if (recent.length >= cfg.rateLimitPerHour) {
        out.rateLimited++;
        await audit({ action: "notify.suppressed", actor, target: ch.name, details: { event: e.type, key: e.key.slice(0, 120), reason: "rate-limit" } }, store, now);
        continue;
      }
      try {
        await deliver(ch, e, deps);
        state.sent[k] = now.toISOString();
        state.log[ch.id] = [...recent, now.toISOString()];
        out.sent++;
        await audit({ action: "notify.sent", actor, target: ch.name, details: { event: e.type, key: e.key.slice(0, 120), kind: ch.kind } }, store, now);
      } catch (err) {
        out.failed++;
        await audit({ action: "notify.failed", actor, target: ch.name, outcome: "error", details: { event: e.type, kind: ch.kind, error: err instanceof Error ? err.message.slice(0, 120) : "error" } }, store, now);
      }
    }
  }
  // Prune state older than the dedupe window.
  for (const [k, v] of Object.entries(state.sent)) if (t - Date.parse(v) > dedupeMs) delete state.sent[k];
  for (const id of Object.keys(state.log)) {
    state.log[id] = state.log[id]!.filter((x) => t - Date.parse(x) < 3600_000);
    if (!state.log[id]!.length) delete state.log[id];
  }
  await store.putConfig("notify-state", state);
  return out;
}
