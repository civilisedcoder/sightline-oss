/**
 * The one price-lookup layer. Every calculation reads list prices through
 * here: the synced price book first (when one is active), then the prices
 * bundled with this build. Lookups are synchronous and deterministic.
 *
 * Determinism across a sync: a scan or estimate runs inside withPinnedPrices,
 * and a newly activated book waits until no pinned work is running, so one
 * scan never mixes two price versions. Isomorphic (no Node-only imports): the
 * browser bundle simply always sees the bundled prices.
 */
import type { LlmPrice, LlmPriceTable } from "@/lib/llm-prices";
import { BUNDLED_AS_OF, BUNDLED_VERSION, bundledPrices } from "./bundled";
import type { PriceBook, PricingStamp } from "./types";

let active: PriceBook | null = null;
let pending: { book: PriceBook | null } | null = null;
let pins = 0;

/** List price for a SKU key (keys.ts): synced first, then bundled; undefined when neither has it. */
export function priceOf(key: string): number | undefined {
  const synced = active?.prices[key];
  if (typeof synced === "number" && Number.isFinite(synced)) return synced;
  return bundledPrices()[key];
}

/** True when the synced book supplied this key (for "where did this price come from"). */
export function isSyncedPrice(key: string): boolean {
  return typeof active?.prices[key] === "number";
}

export function activePriceBook(): PriceBook | null {
  return active;
}

/** Activate a book (null = bundled only). Deferred while pinned work runs. */
export function setActivePriceBook(book: PriceBook | null): void {
  if (pins > 0) {
    pending = { book };
    return;
  }
  active = book;
  bedrockCache = null;
}

/** Run `fn` with prices pinned: no book swap takes effect until it finishes. */
export async function withPinnedPrices<T>(fn: (stamp: PricingStamp) => Promise<T>): Promise<T> {
  pins++;
  try {
    return await fn(pricingStamp());
  } finally {
    pins--;
    if (pins === 0 && pending) {
      const p = pending;
      pending = null;
      setActivePriceBook(p.book);
    }
  }
}

/** Newest publication date (YYYY-MM-DD) behind the active AWS prices. */
function syncedAsOf(book: PriceBook): string {
  const dates = book.sources.filter((s) => s.id.startsWith("aws-") && (s.status === "ok" || s.status === "unchanged") && s.publishedAt).map((s) => s.publishedAt!.slice(0, 10));
  return dates.sort().at(-1) ?? book.createdAt.slice(0, 10);
}

/** Which prices calculations are using right now (stored on every scan and estimate). */
export function pricingStamp(): PricingStamp {
  if (!active) return { version: BUNDLED_VERSION, source: "bundled", asOf: BUNDLED_AS_OF };
  return { version: active.version, source: "synced", asOf: syncedAsOf(active) };
}

let bedrockCache: { version: string; bundled: readonly unknown[]; rows: unknown[] } | null = null;

/**
 * Bedrock token prices: synced rows replace bundled rows for the same model
 * and region; bundled rows the sync didn't cover stay.
 */
export function activeBedrockRows<T extends Pick<LlmPrice, "model" | "regions">>(bundled: readonly T[]): T[] {
  if (!active?.bedrock.length) return bundled as T[];
  if (bedrockCache?.version === active.version && bedrockCache.bundled === bundled) return bedrockCache.rows as T[];
  const synced = new Map(active.bedrock.map((r) => [`${r.model}|${r.regions[0]}`, r as unknown as T]));
  const rows: T[] = [];
  for (const b of bundled) {
    const keep = b.regions.filter((rg) => !synced.has(`${b.model}|${rg}`));
    if (keep.length) rows.push(keep.length === b.regions.length ? b : { ...b, regions: keep });
  }
  rows.push(...synced.values());
  bedrockCache = { version: active.version, bundled, rows };
  return rows;
}

/** A third-party LLM price table from the verified feed, if the active book has one. */
export function activeFeedTable(name: string): LlmPriceTable | undefined {
  return active?.feed?.tables[name];
}
