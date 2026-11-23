/**
 * Custom providers and their imported cost lines, in the platform store
 * (Postgres `platform_config` per tenant when DATABASE_URL is set, otherwise
 * files under .data/platform/). Layout:
 *   custom-providers                 provider list with per-month summaries
 *   custom-lines-<providerId>-<YYYY-MM>   aggregated daily lines for one month
 *   custom-imports-<providerId>      last 50 import records
 * Lines hold billing data only (no credentials), so nothing here is sealed.
 *
 * Re-imports are idempotent: an upload replaces the provider's lines for
 * every month it contains and leaves other months alone, and a byte-identical
 * file that is already the source of all its months changes nothing.
 */
import { randomBytes } from "crypto";
import { readDoc, updateDoc } from "@/lib/platform/docs";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { AWS_PROVIDER } from "@/lib/cost-data/types";
import { FocusImportError, type MonthPreview, type ParsedImport, type StoredLine } from "./focus";

export const MAX_PROVIDERS = 20;
const LIST_KEY = "custom-providers";
const MAX_HISTORY = 50;
export const monthKey = (id: string, month: string) => `custom-lines-${id}-${month}`;
const importsKey = (id: string) => `custom-imports-${id}`;

const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._&+()-]{0,39}$/u;
const CURRENCY_RE = /^[A-Z]{3}$/;
const ID_RE = /^cp-[a-z0-9]{8}$/;
export const isProviderId = (v: string) => ID_RE.test(v);

export interface MonthSummary {
  lines: number;
  billed: number;
  effective: number;
  importId: string;
  sha256: string;
  importedAt: string;
}

export interface CustomProvider {
  id: string;
  /** Shown as the "provider" dimension value in the cost explorer. */
  name: string;
  /** ISO 4217; every imported row must use it. */
  currency: string;
  description?: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  months: Record<string, MonthSummary>;
  /**
   * Set when a native connector (Datadog, Snowflake, MongoDB Atlas, Databricks, Confluent Cloud, Redis Cloud, New Relic) fills this provider. CSV imports are
   * refused for it (one source per bill), and it is deleted with its connection.
   */
  connector?: ProviderConnector;
  /**
   * The bill is already on the AWS bill (bought through AWS Marketplace), so
   * its lines stay out of cost views to avoid counting it twice.
   */
  excludeFromCosts?: boolean;
}

export interface ProviderConnector {
  kind: "datadog" | "snowflake" | "mongodb-atlas" | "databricks" | "confluent" | "redis-cloud" | "newrelic";
  /** Datadog site, the Snowflake account identifier, the Atlas organisation id, the Databricks workspace host, api.confluent.cloud, api.redislabs.com, or the New Relic account and region. */
  connectionId: string;
  site: string;
}

export interface MonthDoc {
  v: 1;
  importId: string;
  sha256: string;
  lines: StoredLine[];
}

export interface ImportRecord {
  id: string;
  at: string;
  by: string;
  sha256: string;
  rows: number;
  spreadRows: number;
  billed: number;
  effective: number;
  months: string[];
  /** Per month: total billed before and after this import (before is 0 for a new month). */
  changes: { month: string; before: number; after: number }[];
  outcome: "applied" | "unchanged";
}

export class CustomProviderError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message);
  }
}

export const listProviders = (store: PlatformStore = getPlatformStore()) => readDoc<CustomProvider[]>(LIST_KEY, [], store);
export const getProvider = async (id: string, store: PlatformStore = getPlatformStore()) => (await listProviders(store)).find((p) => p.id === id);

function parseProviderInput(raw: unknown, list: CustomProvider[], existing?: CustomProvider): { name: string; currency: string; description?: string } {
  const r = (raw ?? {}) as Record<string, unknown>;
  const name = String(r.name ?? existing?.name ?? "").trim();
  if (!NAME_RE.test(name)) throw new CustomProviderError("Name is required: 1-40 letters, digits, spaces or . _ & + ( ) -");
  if (name.toUpperCase() === AWS_PROVIDER) throw new CustomProviderError('"AWS" is reserved for your AWS bill');
  if (list.some((p) => p.id !== existing?.id && p.name.toLowerCase() === name.toLowerCase())) throw new CustomProviderError(`A provider named "${name}" already exists`);
  const currency = String(r.currency ?? existing?.currency ?? "USD").trim().toUpperCase();
  if (!CURRENCY_RE.test(currency)) throw new CustomProviderError("Currency must be an ISO 4217 code such as USD, GBP or EUR");
  if (existing && currency !== existing.currency && Object.keys(existing.months).length) {
    throw new CustomProviderError("Currency can't change once data is imported; delete the provider's data first");
  }
  const description = typeof r.description === "string" ? r.description.trim().slice(0, 300) || undefined : existing?.description;
  return { name, currency, ...(description ? { description } : {}) };
}

export function createProvider(raw: unknown, by: string, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<CustomProvider> {
  return updateDoc<CustomProvider[], CustomProvider>(
    LIST_KEY,
    [],
    (list) => {
      if (list.length >= MAX_PROVIDERS) throw new CustomProviderError(`At most ${MAX_PROVIDERS} custom providers`);
      const at = now.toISOString();
      const p: CustomProvider = { id: `cp-${randomBytes(6).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "0").slice(0, 8)}`, ...parseProviderInput(raw, list), createdAt: at, createdBy: by, updatedAt: at, months: {} };
      return { doc: [...list, p], result: p };
    },
    store
  );
}

export function updateProvider(id: string, raw: unknown, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<CustomProvider> {
  return updateDoc<CustomProvider[], CustomProvider>(
    LIST_KEY,
    [],
    (list) => {
      const existing = list.find((p) => p.id === id);
      if (!existing) throw new CustomProviderError("Custom provider not found", 404);
      // description is re-derived (kept when omitted, cleared by ""), so don't let the old one leak through the spread.
      const { description: _old, ...base } = existing;
      void _old;
      const p: CustomProvider = { ...base, ...parseProviderInput(raw, list, existing), updatedAt: now.toISOString() };
      return { doc: list.map((x) => (x.id === id ? p : x)), result: p };
    },
    store
  );
}

/**
 * Remove a provider and blank its stored months. Returns the months cleared, or null if not found.
 * A connector-managed provider is only removed with its connection (opts.connectionId).
 */
export async function deleteProvider(id: string, store: PlatformStore = getPlatformStore(), opts: { connectionId?: string } = {}): Promise<string[] | null> {
  const removed = await updateDoc<CustomProvider[], CustomProvider | undefined>(
    LIST_KEY,
    [],
    (list) => {
      const p = list.find((x) => x.id === id);
      if (p?.connector && p.connector.connectionId !== opts.connectionId) throw new CustomProviderError(`${p.name} is synced by a ${connectorLabel(p.connector)} connection; delete the connection instead`, 409);
      return { doc: list.filter((x) => x.id !== id), result: p };
    },
    store
  );
  if (!removed) return null;
  const months = Object.keys(removed.months);
  for (const m of months) await store.putConfig<MonthDoc>(monthKey(id, m), { v: 1, importId: "", sha256: "", lines: [] });
  return months;
}

/** Clear one month (e.g. a wrong upload) without touching the others. */
export function clearMonth(id: string, month: string, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<boolean> {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new CustomProviderError("month must be YYYY-MM");
  return updateDoc<CustomProvider[], boolean>(
    LIST_KEY,
    [],
    async (list) => {
      const p = list.find((x) => x.id === id);
      if (!p) throw new CustomProviderError("Custom provider not found", 404);
      if (!p.months[month]) return { doc: list, result: false };
      await store.putConfig<MonthDoc>(monthKey(id, month), { v: 1, importId: "", sha256: "", lines: [] });
      const months = { ...p.months };
      delete months[month];
      return { doc: list.map((x) => (x.id === id ? { ...p, months, updatedAt: now.toISOString() } : x)), result: true };
    },
    store
  );
}

export const listImports = (id: string, store: PlatformStore = getPlatformStore()) => readDoc<ImportRecord[]>(importsKey(id), [], store);

/** Before/after per month, for the preview and the import record. */
export function monthChanges(p: CustomProvider, months: MonthPreview[]) {
  return months.map((m) => ({ month: m.month, before: p.months[m.month]?.billed ?? 0, after: m.billed }));
}

/**
 * Store a validated import. Serialised with every other change to the
 * provider list, so two uploads can't interleave their month writes.
 */
export function applyImport(id: string, parsed: ParsedImport, by: string, store: PlatformStore = getPlatformStore(), now = new Date(), opts: { connectionId?: string } = {}): Promise<ImportRecord> {
  return updateDoc<CustomProvider[], ImportRecord>(
    LIST_KEY,
    [],
    async (list) => {
      const p = list.find((x) => x.id === id);
      if (!p) throw new CustomProviderError("Custom provider not found", 404);
      // One source per bill: a connector-managed provider takes no CSV uploads (and a CSV provider no connector data).
      if ((p.connector?.connectionId ?? undefined) !== opts.connectionId) {
        throw new CustomProviderError(p.connector ? `${p.name} is synced from ${connectorLabel(p.connector)}; CSV uploads would double count it` : "This provider is not managed by that connection", 409);
      }
      if (!parsed.months.length) throw new FocusImportError("No cost lines to import");
      const at = now.toISOString();
      const unchanged = parsed.months.every((m) => p.months[m.month]?.sha256 === parsed.sha256);
      const rec: ImportRecord = {
        id: `imp-${randomBytes(6).toString("hex")}`,
        at,
        by,
        sha256: parsed.sha256,
        rows: parsed.rows,
        spreadRows: parsed.spreadRows,
        billed: parsed.billed,
        effective: parsed.effective,
        months: parsed.months.map((m) => m.month),
        changes: monthChanges(p, parsed.months),
        outcome: unchanged ? "unchanged" : "applied",
      };
      let next = p;
      if (!unchanged) {
        const months = { ...p.months };
        for (const m of parsed.months) {
          await store.putConfig<MonthDoc>(monthKey(id, m.month), { v: 1, importId: rec.id, sha256: parsed.sha256, lines: parsed.lines.get(m.month) ?? [] });
          months[m.month] = { lines: m.lines, billed: m.billed, effective: m.effective, importId: rec.id, sha256: parsed.sha256, importedAt: at };
        }
        next = { ...p, months, updatedAt: at };
      }
      await updateDoc<ImportRecord[], void>(importsKey(id), [], (h) => ({ doc: [rec, ...h].slice(0, MAX_HISTORY), result: undefined }), store);
      return { doc: list.map((x) => (x.id === id ? next : x)), result: rec };
    },
    store
  );
}

export const connectorLabel = (c: ProviderConnector) => (c.kind === "datadog" ? `Datadog (${c.site})` : c.kind === "snowflake" ? `Snowflake (${c.site})` : c.kind === "mongodb-atlas" ? `MongoDB Atlas (${c.site})` : c.kind === "databricks" ? `Databricks (${c.site})` : c.kind === "confluent" ? "Confluent Cloud" : c.kind === "redis-cloud" ? "Redis Cloud" : c.kind === "newrelic" ? `New Relic (${c.site})` : c.kind);

/** Attach, update or remove a provider's connector link (connections.ts only). */
export function setProviderConnector(id: string, connector: ProviderConnector | null, excludeFromCosts: boolean, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<CustomProvider> {
  return updateDoc<CustomProvider[], CustomProvider>(
    LIST_KEY,
    [],
    (list) => {
      const p = list.find((x) => x.id === id);
      if (!p) throw new CustomProviderError("Custom provider not found", 404);
      const { connector: _c, excludeFromCosts: _x, ...base } = p;
      void _c;
      void _x;
      const next: CustomProvider = { ...base, ...(connector ? { connector } : {}), ...(excludeFromCosts ? { excludeFromCosts: true } : {}), updatedAt: now.toISOString() };
      return { doc: list.map((x) => (x.id === id ? next : x)), result: next };
    },
    store
  );
}

export async function readMonth(id: string, month: string, store: PlatformStore = getPlatformStore()): Promise<StoredLine[]> {
  return (await store.getConfig<MonthDoc>(monthKey(id, month)))?.lines ?? [];
}
