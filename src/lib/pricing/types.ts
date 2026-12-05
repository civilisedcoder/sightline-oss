/**
 * Price data model shared by the bundled tables, the weekly sync and every
 * calculation that needs a list price.
 *
 * AWS list prices are kept as one flat map of SKU key → USD (see keys.ts), so
 * guards, diffs, storage and lookups treat every price the same way. LLM rows
 * carry model metadata (family / tier) used by the downgrade ladders.
 */
import type { LlmPrice, LlmPriceTable } from "@/lib/llm-prices";

export const PRICE_SOURCES = ["aws-ec2", "aws-rds", "aws-eks", "aws-elb", "aws-cloudwatch", "aws-bedrock", "feed-llm"] as const;
export type PriceSourceId = (typeof PRICE_SOURCES)[number];

export type SourceStatus = "ok" | "unchanged" | "error" | "skipped" | "rejected";

/** What one source contributed to a sync, with provenance. */
export interface SourceRecord {
  id: PriceSourceId;
  /** Region of a regional AWS offer file; absent for global sources (the feed). */
  region?: string;
  status: SourceStatus;
  /** Exact URL fetched (offer file or feed). */
  url: string;
  /** AWS offer version (e.g. 20261203190139) or the feed's version. */
  sourceVersion?: string;
  /** AWS "Publication Date" or the feed's issuedAt. */
  publishedAt?: string;
  fetchedAt: string;
  /** sha256 of the bytes downloaded (hex). */
  checksum?: string;
  bytes?: number;
  durationMs?: number;
  /** Prices this source supplied. */
  skus: number;
  error?: string;
}

/** Third-party LLM price tables from the signed Sightline price feed. */
export interface FeedTables {
  version: string;
  issuedAt: string;
  keyId: string;
  url: string;
  checksum: string;
  tables: Record<string, LlmPriceTable>;
}

/** One synced, validated set of prices. Bundled tables fill anything it lacks. */
export interface PriceBook {
  schema: 1;
  /** e.g. "2026-12-05T11-45-00Z.3f9a1c2b" (time + checksum prefix). */
  version: string;
  createdAt: string;
  /** sha256 over the canonical prices (hex). */
  checksum: string;
  /** AWS list prices by SKU key (keys.ts), USD. */
  prices: Record<string, number>;
  /** Amazon Bedrock token prices from the AWS Price List (USD per 1M tokens). */
  bedrock: LlmPrice[];
  feed?: FeedTables;
  sources: SourceRecord[];
  /** Set when an admin restored this version. */
  restoredAt?: string;
}

/** Recorded on every scan / estimate: which prices it used. */
export interface PricingStamp {
  /** Synced book version, or "bundled-<date>" when only bundled prices exist. */
  version: string;
  /** "synced" when a synced book was active, else "bundled". */
  source: "synced" | "bundled";
  /** Newest AWS publication date behind the prices (YYYY-MM-DD). */
  asOf: string;
}
