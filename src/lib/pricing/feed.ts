/**
 * The Sightline price feed: list prices that have no official machine-readable
 * API (third-party LLM providers such as the Anthropic API). Published as a
 * signed JWS (pricing/feed/llm-prices.jws, generated from llm-prices.json by
 * scripts/pricing/sign-feed.mjs) and verified with an embedded public key
 * before anything in it is applied. Schema-checked field by field.
 */
import type { LlmPrice, LlmPriceTable } from "@/lib/llm-prices";
import { FEED_TYP, verifySigned } from "./signed";
import { arr, DATE_RE, HTTPS_RE, ISO_RE, num, obj, SchemaError, str } from "./validate";

export const DEFAULT_FEED_URL = "https://raw.githubusercontent.com/civilisedcoder/sightline-oss/main/pricing/feed/llm-prices.jws";
export const FEED_VERSION_RE = /^\d{4}-\d{2}-\d{2}\.\d{1,4}$/;

export interface PriceFeed {
  schema: 1;
  kind: "sightline-price-feed";
  version: string;
  issuedAt: string;
  tables: Record<string, LlmPriceTable>;
}

function model(v: unknown, at: string): LlmPrice {
  const o = obj(v, at);
  const regions = arr(o.regions, `${at}.regions`, 40).map((r, i) => str(r, `${at}.regions[${i}]`, { max: 30, re: /^[a-z0-9-]+$/ }));
  const out: LlmPrice = {
    model: str(o.model, `${at}.model`, { max: 80 }),
    provider: str(o.provider, `${at}.provider`, { max: 40 }),
    family: str(o.family, `${at}.family`, { max: 40, re: /^[a-z0-9-]+$/ }),
    tier: num(o.tier, `${at}.tier`, 0, 10),
    regions,
    inputPer1M: num(o.inputPer1M, `${at}.inputPer1M`, 0, 10_000),
    outputPer1M: num(o.outputPer1M, `${at}.outputPer1M`, 0, 10_000),
    source: str(o.source, `${at}.source`, { max: 300, re: HTTPS_RE }),
    effectiveDate: str(o.effectiveDate, `${at}.effectiveDate`, { max: 10, re: DATE_RE }),
  };
  if (o.cacheReadPer1M !== undefined) out.cacheReadPer1M = num(o.cacheReadPer1M, `${at}.cacheReadPer1M`, 0, 10_000);
  if (o.cacheWritePer1M !== undefined) out.cacheWritePer1M = num(o.cacheWritePer1M, `${at}.cacheWritePer1M`, 0, 10_000);
  if (!Number.isInteger(out.tier)) throw new SchemaError(`${at}.tier must be an integer`);
  return out;
}

function table(v: unknown, at: string): LlmPriceTable {
  const o = obj(v, at);
  const models = arr(o.models, `${at}.models`, 500).map((m, i) => model(m, `${at}.models[${i}]`));
  if (!models.length) throw new SchemaError(`${at}.models is empty`);
  return {
    name: str(o.name, `${at}.name`),
    version: str(o.version, `${at}.version`, { max: 40 }),
    retrievedAt: str(o.retrievedAt, `${at}.retrievedAt`, { max: 10, re: DATE_RE }),
    source: str(o.source, `${at}.source`, { max: 300, re: HTTPS_RE }),
    notes: arr(o.notes ?? [], `${at}.notes`, 20).map((n, i) => str(n, `${at}.notes[${i}]`, { max: 500 })),
    models,
  };
}

/** Validate a decoded feed payload (throws SchemaError). */
export function parseFeed(text: string): PriceFeed {
  if (text.length > 512_000) throw new SchemaError("feed too large");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SchemaError("feed is not JSON");
  }
  const o = obj(raw, "feed");
  if (o.schema !== 1) throw new SchemaError("unsupported feed schema");
  if (o.kind !== "sightline-price-feed") throw new SchemaError("not a Sightline price feed");
  const t = obj(o.tables, "feed.tables");
  const names = Object.keys(t);
  if (!names.length || names.length > 20) throw new SchemaError("feed.tables must have 1-20 tables");
  const tables: Record<string, LlmPriceTable> = {};
  for (const n of names) {
    if (!/^[a-z0-9-]{1,40}$/.test(n)) throw new SchemaError("invalid table name");
    tables[n] = table(t[n], `feed.tables.${n}`);
  }
  return {
    schema: 1,
    kind: "sightline-price-feed",
    version: str(o.version, "feed.version", { max: 20, re: FEED_VERSION_RE }),
    issuedAt: str(o.issuedAt, "feed.issuedAt", { max: 30, re: ISO_RE }),
    tables,
  };
}

/** Verify the signature, then the schema. Rejects anything unsigned or invalid. */
export async function verifyFeed(jws: string, keys?: Readonly<Record<string, string>>): Promise<PriceFeed & { keyId: string }> {
  const { payload, keyId } = await verifySigned(jws, FEED_TYP, keys);
  return { ...parseFeed(payload), keyId };
}

/** "2026-12-05.2" ordering: date, then sequence. */
export function compareFeedVersions(a: string, b: string): number {
  const [da, sa] = a.split(".");
  const [db, sb] = b.split(".");
  return da! < db! ? -1 : da! > db! ? 1 : Number(sa) - Number(sb);
}
