/**
 * When the weekly price sync is due. Weekly by default (168 h after the last
 * completed sync); SIGHTLINE_PRICING_SYNC_CRON picks exact times instead.
 * A failed attempt is retried after 6 hours rather than waiting a week, and
 * a deployment that has never synced syncs shortly after start.
 */
import type { PricingConfig } from "./config";
import { cronMatches, previousFire } from "./cron";
import type { SyncRun } from "./store";

export const RETRY_AFTER_MS = 6 * 3_600_000;

const attempted = (r: SyncRun) => r.status !== "locked" && r.status !== "disabled";
const completed = (r: SyncRun) => r.status === "ok" || r.status === "partial" || r.status === "unchanged";

export interface Due {
  due: boolean;
  reason: string;
  /** Next planned run (ISO), when known. */
  nextAt?: string;
}

function nextCronFire(cfg: PricingConfig, from: Date): string | undefined {
  if (!cfg.cron) return undefined;
  const t = new Date(from);
  t.setUTCSeconds(0, 0);
  for (let i = 0; i < 32 * 24 * 60; i++) {
    t.setUTCMinutes(t.getUTCMinutes() + 1);
    if (cronMatches(cfg.cron, t)) return t.toISOString();
  }
  return undefined;
}

export function pricingSyncDue(cfg: PricingConfig, runs: readonly SyncRun[], now: Date): Due {
  if (cfg.mode === "off") return { due: false, reason: "sync is off (SIGHTLINE_PRICING_SYNC=off)" };
  if (cfg.mode === "external") return { due: false, reason: "scheduled externally (SIGHTLINE_PRICING_SYNC=external)" };
  const last = runs.find(attempted);
  const lastOk = runs.find(completed);
  if (!last) return { due: true, reason: "never synced" };
  if (last.status === "failed" && now.getTime() - Date.parse(last.finishedAt) >= RETRY_AFTER_MS) return { due: true, reason: "retrying after a failed sync" };
  if (cfg.cron) {
    const prev = previousFire(cfg.cron, now);
    const due = Boolean(prev && Date.parse(last.startedAt) < prev.getTime() && last.status !== "failed");
    return { due, reason: due ? `cron ${cfg.cronExpr}` : "waiting for the next cron time", nextAt: nextCronFire(cfg, now) };
  }
  const intervalMs = cfg.intervalHours * 3_600_000;
  const ref = lastOk ? Date.parse(lastOk.startedAt) : Date.parse(last.finishedAt);
  const nextAt = new Date(ref + (lastOk ? intervalMs : RETRY_AFTER_MS)).toISOString();
  const due = lastOk ? now.getTime() - ref >= intervalMs : now.getTime() - ref >= RETRY_AFTER_MS;
  return { due, reason: due ? `last sync is older than ${cfg.intervalHours} hours` : "up to date", nextAt };
}
