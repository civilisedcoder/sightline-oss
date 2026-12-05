/**
 * Weekly price sync. Fetches only what Sightline prices, from two places:
 *  1. The public AWS Price List bulk offer files (unauthenticated, free, no
 *     IAM): per-region CSVs for EC2 (instances, EBS, NAT), RDS, EKS, ELB and
 *     CloudWatch, plus both Bedrock offers. Each file is streamed and filtered
 *     row by row; an offer whose version (from its region_index.json) hasn't
 *     changed since the last sync is not downloaded again.
 *  2. The signed Sightline price feed, for LLM providers with no price API.
 * Every source is validated and guarded (guards.ts); a failing source keeps
 * its last good prices. The result is a new versioned book in the store, made
 * active for every later calculation (bundled prices fill any gaps).
 */
import { createHash, randomUUID } from "node:crypto";
import type { LlmPrice } from "@/lib/llm-prices";
import type { PlatformStore } from "@/lib/platform/store";
import { audit } from "@/lib/platform/audit";
import { BEDROCK_LLM_PRICES } from "@/lib/llm-prices";
import { activePriceBook } from "./active";
import { AWS_OFFERS, BEDROCK_OFFERS, bedrockCollector, COLLECTORS, REGION_RE, type AwsPriceSource } from "./aws-offers";
import { bundledPrices } from "./bundled";
import type { PricingConfig } from "./config";
import { readOfferCsv } from "./csv";
import { compareFeedVersions, verifyFeed } from "./feed";
import { checkSource } from "./guards";
import { keyRegion, keySource } from "./keys";
import { acquireSyncLock, loadBooks, activeVersion, recordRun, releaseSyncLock, saveAndActivate, type PriceChange, type SyncRun } from "./store";
import type { FeedTables, PriceBook, SourceRecord } from "./types";
import { obj, str } from "./validate";

type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

export interface SyncDeps {
  store: PlatformStore;
  config: PricingConfig;
  fetch?: FetchLike;
  now?: () => Date;
  trigger: SyncRun["trigger"];
  actor?: string;
  /** Override the per-file timeout (tests). */
  timeoutMs?: number;
  /** Tests: the bundled baseline (default: the tables shipped with this build) and feed public keys. */
  bundled?: Record<string, number>;
  bundledBedrock?: LlmPrice[];
  feedKeys?: Readonly<Record<string, string>>;
}

const UA = { "user-agent": "sightline-pricing-sync", accept: "*/*" };
const LOCK_TTL_MS = 45 * 60_000;
let inProcess: Promise<SyncRun> | null = null;

class SourceError extends Error {}

function errText(e: unknown): string {
  if (e instanceof Error) return (e.name === "TimeoutError" || e.name === "AbortError" ? "timed out" : e.message).slice(0, 200);
  return "failed";
}

async function getJson(f: FetchLike, url: string, timeoutMs: number): Promise<unknown> {
  const res = await f(url, { headers: UA, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new SourceError(`HTTP ${res.status} from ${new URL(url).host}`);
  const text = await res.text();
  if (text.length > 5_000_000) throw new SourceError("index too large");
  try {
    return JSON.parse(text);
  } catch {
    throw new SourceError("index is not JSON");
  }
}

/** region → { version, csv URL } from an offer's region_index.json (schema-checked, URLs pinned to the offer). */
async function regionIndex(f: FetchLike, base: string, offer: string, timeoutMs: number): Promise<Map<string, { version: string; url: string }>> {
  const doc = obj(await getJson(f, `${base}/offers/v1.0/aws/${offer}/current/region_index.json`, timeoutMs), "region index");
  const regions = obj(doc.regions, "region index.regions");
  const out = new Map<string, { version: string; url: string }>();
  const re = new RegExp(`^/offers/v1\\.0/aws/${offer}/(\\d{14})/([a-z0-9-]+)/index\\.json$`);
  for (const [code, v] of Object.entries(regions)) {
    if (!REGION_RE.test(code)) continue;
    const path = str(obj(v, `region ${code}`).currentVersionUrl, `region ${code}.currentVersionUrl`, { max: 200 });
    const m = re.exec(path);
    if (!m || m[2] !== code) continue;
    out.set(code, { version: m[1]!, url: `${base}${path.replace(/index\.json$/, "index.csv")}` });
  }
  return out;
}

async function streamCsv(f: FetchLike, url: string, timeoutMs: number, onRow: (get: (c: string) => string) => void) {
  const res = await f(url, { headers: UA, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok || !res.body) throw new SourceError(`HTTP ${res.status} from ${new URL(url).host}`);
  return readOfferCsv(res.body as unknown as AsyncIterable<Uint8Array>, onRow);
}

/** Canonical checksum over prices + Bedrock rows + feed version (key order independent). */
export function bookChecksum(prices: Record<string, number>, bedrock: LlmPrice[], feed?: FeedTables): string {
  const h = createHash("sha256");
  for (const k of Object.keys(prices).sort()) h.update(`${k}=${prices[k]}\n`);
  for (const r of [...bedrock].sort((a, b) => `${a.model}|${a.regions[0]}`.localeCompare(`${b.model}|${b.regions[0]}`)))
    h.update(`b:${r.model}|${r.regions.join(",")}|${r.inputPer1M}|${r.outputPer1M}|${r.cacheReadPer1M ?? ""}|${r.cacheWritePer1M ?? ""}\n`);
  if (feed) h.update(`feed:${feed.version}:${feed.checksum}\n`);
  return h.digest("hex");
}

const bedrockKey = (r: LlmPrice) => `llm:bedrock:${r.regions[0]}:${r.model}`;
function bedrockFlat(rows: readonly LlmPrice[], region: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) {
    if (!r.regions.includes(region)) continue;
    out[`llm:bedrock:${region}:${r.model}:in`] = r.inputPer1M;
    out[`llm:bedrock:${region}:${r.model}:out`] = r.outputPer1M;
  }
  return out;
}
function feedFlat(tables: FeedTables["tables"]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [t, tab] of Object.entries(tables))
    for (const m of tab.models) {
      out[`llm:${t}:${m.regions.join(",")}:${m.model}:in`] = m.inputPer1M;
      out[`llm:${t}:${m.regions.join(",")}:${m.model}:out`] = m.outputPer1M;
    }
  return out;
}

/** Run one sync (single-flight in this process, leased across replicas). */
export function runPricingSync(d: SyncDeps): Promise<SyncRun> {
  if (inProcess) return inProcess.then((r) => ({ ...r, status: "locked" as const, id: randomUUID() }));
  inProcess = doSync(d).finally(() => {
    inProcess = null;
  });
  return inProcess;
}

async function doSync(d: SyncDeps): Promise<SyncRun> {
  const now = d.now ?? (() => new Date());
  const f: FetchLike = d.fetch ?? ((u, i) => fetch(u, i));
  const started = now();
  const id = randomUUID();
  const base = (status: SyncRun["status"], extra: Partial<SyncRun> = {}): SyncRun => {
    const fin = now();
    return { id, trigger: d.trigger, actor: d.actor, startedAt: started.toISOString(), finishedAt: fin.toISOString(), durationMs: fin.getTime() - started.getTime(), status, activeVersion: activePriceBook()?.version ?? null, sources: [], bytes: 0, skus: 0, changes: { changed: 0, added: 0, sample: [] }, rejected: [], ...extra };
  };
  if (d.config.mode === "off") return base("disabled", { error: "SIGHTLINE_PRICING_SYNC=off" });
  const holder = `${process.pid}:${id}`;
  if (!(await acquireSyncLock(d.store, holder, LOCK_TTL_MS, started.getTime()))) return base("locked", { error: "another sync is running" });
  try {
    const run = await syncLocked(d, f, now, started, id);
    await recordRun(d.store, run);
    await audit({ action: "pricing.sync", actor: { sub: d.actor ?? "scheduler", via: d.trigger }, target: run.activated ?? run.activeVersion ?? "bundled", outcome: run.status === "failed" ? "error" : "ok", details: { status: run.status, skus: run.skus, bytes: run.bytes, changed: run.changes.changed, added: run.changes.added, rejected: run.rejected.length } }, d.store, now());
    return run;
  } catch (err) {
    const run = base("failed", { error: errText(err) });
    await recordRun(d.store, run).catch(() => undefined);
    return run;
  } finally {
    await releaseSyncLock(d.store, holder).catch(() => undefined);
  }
}

async function syncLocked(d: SyncDeps, f: FetchLike, now: () => Date, started: Date, id: string): Promise<SyncRun> {
  const cfg = d.config;
  const timeout = d.timeoutMs ?? 15 * 60_000;
  const prevVersion = await activeVersion(d.store);
  const prev = prevVersion ? ((await loadBooks(d.store)).find((b) => b.version === prevVersion) ?? null) : null;
  const bundled = d.bundled ?? bundledPrices();
  const bundledBedrock = d.bundledBedrock ?? BEDROCK_LLM_PRICES.models;
  const baselineOf = (k: string) => prev?.prices[k] ?? bundled[k];

  const sources: SourceRecord[] = [];
  const rejected: SyncRun["rejected"] = [];
  const prices: Record<string, number> = {};
  const prevRecord = (id2: string, region?: string) => prev?.sources.find((s) => s.id === id2 && s.region === region && (s.status === "ok" || s.status === "unchanged"));
  /** Carry the previous book's prices for a source/region (unchanged, failed or rejected). */
  const carry = (src: AwsPriceSource, region: string) => {
    for (const [k, v] of Object.entries(prev?.prices ?? {})) if (keySource(k) === src && keyRegion(k) === region) prices[k] = v;
  };

  // 1. AWS offers.
  for (const src of Object.keys(AWS_OFFERS) as AwsPriceSource[]) {
    const offer = AWS_OFFERS[src];
    let index: Map<string, { version: string; url: string }> | null = null;
    let indexError = "";
    try {
      index = await regionIndex(f, cfg.awsBaseUrl, offer, 60_000);
    } catch (e) {
      indexError = errText(e);
    }
    for (const region of cfg.regions) {
      const fetchedAt = now().toISOString();
      const entry = index?.get(region);
      const url = entry?.url ?? `${cfg.awsBaseUrl}/offers/v1.0/aws/${offer}/current/${region}/index.csv`;
      if (!index || !entry) {
        carry(src, region);
        sources.push({ id: src, region, status: index ? "skipped" : "error", url, fetchedAt, skus: 0, error: index ? `${offer} is not offered in ${region}` : indexError });
        continue;
      }
      const before = prevRecord(src, region);
      if (before?.sourceVersion === entry.version) {
        carry(src, region);
        sources.push({ ...before, status: "unchanged", fetchedAt, durationMs: 0, bytes: 0 });
        continue;
      }
      const t0 = Date.now();
      try {
        const col = COLLECTORS[src](region);
        const stats = await streamCsv(f, entry.url, timeout, col.onRow);
        const { prices: got } = col.result();
        const baseline: Record<string, number> = {};
        for (const [k, v] of Object.entries({ ...bundled, ...(prev?.prices ?? {}) })) if (keySource(k) === src && keyRegion(k) === region) baseline[k] = v;
        const required = Object.keys(bundled).filter((k) => keySource(k) === src && keyRegion(k) === region);
        const g = checkSource(got, baseline, cfg.guards, required);
        const rec: SourceRecord = { id: src, region, status: g.ok ? "ok" : "rejected", url: entry.url, sourceVersion: entry.version, publishedAt: stats.meta.publicationDate, fetchedAt, checksum: stats.sha256, bytes: stats.bytes, durationMs: Date.now() - t0, skus: Object.keys(got).length };
        if (g.ok) Object.assign(prices, got);
        else {
          carry(src, region);
          rec.error = g.reasons.join("; ").slice(0, 300);
          rejected.push({ source: `${src} ${region}`, reasons: g.reasons });
        }
        sources.push(rec);
      } catch (e) {
        carry(src, region);
        sources.push({ id: src, region, status: "error", url: entry.url, fetchedAt, durationMs: Date.now() - t0, skus: 0, error: errText(e) });
      }
    }
  }

  // 2. Bedrock (two offers per region feed one collector).
  const bedrock: LlmPrice[] = [];
  const indexes: Record<string, Map<string, { version: string; url: string }> | string> = {};
  for (const offer of BEDROCK_OFFERS) {
    try {
      indexes[offer] = await regionIndex(f, cfg.awsBaseUrl, offer, 60_000);
    } catch (e) {
      indexes[offer] = errText(e);
    }
  }
  for (const region of cfg.bedrockRegions) {
    const fetchedAt = now().toISOString();
    const entries = BEDROCK_OFFERS.map((o) => ({ offer: o, e: typeof indexes[o] === "string" ? undefined : (indexes[o] as Map<string, { version: string; url: string }>).get(region) }));
    const version = entries.map((x) => x.e?.version ?? "-").join("+");
    const url = entries.map((x) => x.e?.url).filter(Boolean).join(" ") || `${cfg.awsBaseUrl}/offers/v1.0/aws/AmazonBedrock/current/${region}/index.csv`;
    const prevRows = (prev?.bedrock ?? []).filter((r) => r.regions[0] === region);
    if (entries.every((x) => !x.e)) {
      bedrock.push(...prevRows);
      const err = BEDROCK_OFFERS.map((o) => indexes[o]).find((v) => typeof v === "string") as string | undefined;
      sources.push({ id: "aws-bedrock", region, status: err ? "error" : "skipped", url, fetchedAt, skus: 0, error: err ?? `Bedrock is not offered in ${region}` });
      continue;
    }
    const before = prevRecord("aws-bedrock", region);
    if (before?.sourceVersion === version) {
      bedrock.push(...prevRows);
      sources.push({ ...before, status: "unchanged", fetchedAt, durationMs: 0, bytes: 0 });
      continue;
    }
    const t0 = Date.now();
    try {
      const col = bedrockCollector(region);
      const h = createHash("sha256");
      let bytes = 0;
      let published = "";
      for (const x of entries) {
        if (!x.e) continue;
        const stats = await streamCsv(f, x.e.url, timeout, (get) => col.onRow(get, x.offer));
        col.setPublication(stats.meta.publicationDate);
        if ((stats.meta.publicationDate ?? "") > published) published = stats.meta.publicationDate ?? "";
        h.update(stats.sha256);
        bytes += stats.bytes;
      }
      const { rows } = col.result();
      const baseRows = prevRows.length ? prevRows : bundledBedrock.filter((m) => m.regions.includes(region));
      const g = checkSource(bedrockFlat(rows, region), bedrockFlat(baseRows, region), cfg.guards);
      const rec: SourceRecord = { id: "aws-bedrock", region, status: g.ok ? "ok" : "rejected", url, sourceVersion: version, publishedAt: published || undefined, fetchedAt, checksum: h.digest("hex"), bytes, durationMs: Date.now() - t0, skus: rows.length };
      if (g.ok) bedrock.push(...rows);
      else {
        bedrock.push(...prevRows);
        rec.error = g.reasons.join("; ").slice(0, 300);
        rejected.push({ source: `aws-bedrock ${region}`, reasons: g.reasons });
      }
      sources.push(rec);
    } catch (e) {
      bedrock.push(...prevRows);
      sources.push({ id: "aws-bedrock", region, status: "error", url, fetchedAt, durationMs: Date.now() - t0, skus: 0, error: errText(e) });
    }
  }

  // 3. Signed Sightline price feed.
  let feed: FeedTables | undefined = prev?.feed;
  if (cfg.feedUrl) {
    const fetchedAt = now().toISOString();
    const t0 = Date.now();
    try {
      const res = await f(cfg.feedUrl, { headers: UA, signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new SourceError(`HTTP ${res.status} from ${new URL(cfg.feedUrl).host}`);
      const text = await res.text();
      const checksum = createHash("sha256").update(text).digest("hex");
      const parsed = await verifyFeed(text, d.feedKeys);
      if (Date.parse(parsed.issuedAt) > now().getTime() + 86_400_000) throw new SourceError("feed issuedAt is in the future");
      if (prev?.feed && compareFeedVersions(parsed.version, prev.feed.version) < 0) throw new SourceError(`feed ${parsed.version} is older than the active ${prev.feed.version} (rollback refused)`);
      const rec: SourceRecord = { id: "feed-llm", status: "ok", url: cfg.feedUrl, sourceVersion: parsed.version, publishedAt: parsed.issuedAt, fetchedAt, checksum, bytes: text.length, durationMs: Date.now() - t0, skus: Object.values(parsed.tables).reduce((n, t) => n + t.models.length, 0) };
      if (prev?.feed?.version === parsed.version && prev.feed.checksum === checksum) rec.status = "unchanged";
      else {
        const { ANTHROPIC_API_PRICES } = await import("@/lib/llm-prices");
        const baseTables = prev?.feed?.tables ?? { anthropic: ANTHROPIC_API_PRICES };
        const g = checkSource(feedFlat(parsed.tables), feedFlat(baseTables), cfg.guards);
        if (!g.ok) {
          rec.status = "rejected";
          rec.error = g.reasons.join("; ").slice(0, 300);
          rejected.push({ source: "feed-llm", reasons: g.reasons });
        } else feed = { version: parsed.version, issuedAt: parsed.issuedAt, keyId: parsed.keyId, url: cfg.feedUrl, checksum, tables: parsed.tables };
      }
      sources.push(rec);
    } catch (e) {
      sources.push({ id: "feed-llm", status: "error", url: cfg.feedUrl, fetchedAt, durationMs: Date.now() - t0, skus: 0, error: errText(e) });
    }
  }

  // 4. Diff against what calculations used before, then store a new version if anything changed.
  const sample: PriceChange[] = [];
  let changed = 0;
  let added = 0;
  for (const k of Object.keys(prices).sort()) {
    const from = baselineOf(k);
    if (from === undefined) added++;
    else if (from !== prices[k]) {
      changed++;
      if (sample.length < 25) sample.push({ key: k, from, to: prices[k]! });
    }
  }
  const prevBedrock = new Map((prev?.bedrock ?? bundledBedrock.flatMap((m) => m.regions.map((rg) => ({ ...m, regions: [rg] })))).map((r) => [bedrockKey(r), r]));
  for (const r of bedrock) {
    const p = prevBedrock.get(bedrockKey(r));
    if (!p) added++;
    else if (p.inputPer1M !== r.inputPer1M || p.outputPer1M !== r.outputPer1M) {
      changed++;
      if (sample.length < 25) sample.push({ key: `${bedrockKey(r)}:in`, from: p.inputPer1M, to: r.inputPer1M });
    }
  }
  const checksum = bookChecksum(prices, bedrock, feed);
  const fin = now();
  const bytes = sources.reduce((n, s) => n + (s.bytes ?? 0), 0);
  const skus = Object.keys(prices).length + bedrock.length + (feed ? Object.values(feed.tables).reduce((n, t) => n + t.models.length, 0) : 0);
  const fresh = sources.filter((s) => s.status === "ok").length;
  const failed = sources.filter((s) => s.status === "error" || s.status === "rejected").length;
  let activated: string | undefined;
  const hasData = Object.keys(prices).length > 0 || bedrock.length > 0 || Boolean(feed);
  if (hasData && checksum !== prev?.checksum) {
    const version = `${fin.toISOString().slice(0, 19).replace(/:/g, "-")}Z.${checksum.slice(0, 8)}`;
    const book: PriceBook = { schema: 1, version, createdAt: fin.toISOString(), checksum, prices, bedrock, feed, sources };
    await saveAndActivate(d.store, book, fin);
    activated = version;
  }
  const status: SyncRun["status"] = !hasData || (fresh === 0 && failed > 0 && !activated) ? (failed ? "failed" : "unchanged") : failed ? "partial" : activated ? "ok" : "unchanged";
  return {
    id,
    trigger: d.trigger,
    actor: d.actor,
    startedAt: started.toISOString(),
    finishedAt: fin.toISOString(),
    durationMs: fin.getTime() - started.getTime(),
    status,
    activated,
    activeVersion: activated ?? prevVersion,
    sources,
    bytes,
    skus,
    changes: { changed, added, sample },
    rejected,
    error: status === "failed" ? (sources.find((s) => s.error)?.error ?? "no prices") : undefined,
  };
}
