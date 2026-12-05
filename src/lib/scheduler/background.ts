/**
 * In-process background jobs, started once per server process from
 * src/instrumentation.ts. Every 10 minutes it asks whether work is due:
 *  - the weekly price sync (src/lib/pricing/schedule.ts), unless
 *    SIGHTLINE_PRICING_SYNC is off or external;
 *  - the weekly update check, unless SIGHTLINE_UPDATE_CHECK=off.
 * Due-ness is read from the shared store and the sync takes a lease there,
 * so with several replicas only one does the work. Timers are unref'd and
 * failures are logged without detail.
 */
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { pricingConfig } from "@/lib/pricing/config";
import { pricingSyncDue } from "@/lib/pricing/schedule";
import { loadRuns, refreshActivePriceBook } from "@/lib/pricing/store";
import { runPricingSync } from "@/lib/pricing/sync";
import { loadUpdateState, runUpdateCheck, updateCheckDue, updateConfig } from "@/lib/updates/check";
import { editionInfo } from "@/lib/version";

const TICK_MS = 10 * 60_000;
const FIRST_TICK_MS = 90_000;
let started = false;
let ticking = false;

export async function backgroundTick(store: PlatformStore = getPlatformStore(), now = new Date()): Promise<{ pricing?: string; updates?: string }> {
  if (ticking) return {};
  ticking = true;
  const out: { pricing?: string; updates?: string } = {};
  try {
    await refreshActivePriceBook(store, { maxAgeMs: 0 });
    const cfg = pricingConfig();
    const due = pricingSyncDue(cfg, await loadRuns(store), now);
    if (due.due) out.pricing = (await runPricingSync({ store, config: cfg, trigger: "schedule" })).status;
    const ucfg = updateConfig((await editionInfo()).build);
    if (updateCheckDue(ucfg, await loadUpdateState(store), now)) out.updates = (await runUpdateCheck({ store, config: ucfg, now })).error ? "error" : "ok";
  } catch (err) {
    console.warn("[sightline] background job failed:", err instanceof Error ? err.name : "error");
  } finally {
    ticking = false;
  }
  return out;
}

export function startBackgroundJobs(): void {
  if (started || process.env.SIGHTLINE_BACKGROUND_JOBS === "off") return;
  started = true;
  setTimeout(() => void backgroundTick(), FIRST_TICK_MS).unref?.();
  setInterval(() => void backgroundTick(), TICK_MS).unref?.();
}
