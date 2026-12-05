/** Admin view of price data: sources, versions, sync history and schedule. */
import type { PlatformStore } from "@/lib/platform/store";
import { activePriceBook, pricingStamp } from "./active";
import { BUNDLED_AS_OF, BUNDLED_VERSION, bundledPrices } from "./bundled";
import { pricingConfig } from "./config";
import { pricingSyncDue } from "./schedule";
import { loadBooks, loadRuns, refreshActivePriceBook } from "./store";
import { AWS_OFFERS } from "./aws-offers";

export async function pricingAdminView(store: PlatformStore, now = new Date()) {
  await refreshActivePriceBook(store, { maxAgeMs: 0 });
  const cfg = pricingConfig();
  const [books, runs, lock] = await Promise.all([loadBooks(store), loadRuns(store), store.getConfig<{ holder?: string; until?: number }>("pricing-sync-lock")]);
  const active = activePriceBook();
  const due = pricingSyncDue(cfg, runs, now);
  return {
    stamp: pricingStamp(),
    running: Boolean(lock?.holder && lock.until && lock.until > now.getTime()),
    config: {
      mode: cfg.mode,
      schedule: cfg.mode !== "on" ? null : cfg.cronExpr ? `cron "${cfg.cronExpr}" (UTC)` : `every ${cfg.intervalHours} hours`,
      nextAt: due.nextAt ?? null,
      due: due.due,
      dueReason: due.reason,
      regions: cfg.regions,
      bedrockRegions: cfg.bedrockRegions,
      awsBaseUrl: cfg.awsBaseUrl,
      feedUrl: cfg.feedUrl,
      offers: Object.values(AWS_OFFERS),
      guards: cfg.guards,
      warnings: cfg.warnings,
    },
    bundled: { version: BUNDLED_VERSION, asOf: BUNDLED_AS_OF, skus: Object.keys(bundledPrices()).length },
    active: active
      ? { version: active.version, createdAt: active.createdAt, checksum: active.checksum, restoredAt: active.restoredAt ?? null, skus: Object.keys(active.prices).length + active.bedrock.length, sources: active.sources, feed: active.feed ? { version: active.feed.version, issuedAt: active.feed.issuedAt, keyId: active.feed.keyId, tables: Object.keys(active.feed.tables) } : null }
      : null,
    versions: books.map((b) => ({ version: b.version, createdAt: b.createdAt, checksum: b.checksum, skus: Object.keys(b.prices).length + b.bedrock.length, active: b.version === active?.version })),
    runs,
  };
}
