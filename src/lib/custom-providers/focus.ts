/**
 * Custom provider bills from CSV, using FinOps FOCUS 1.x column names
 * (https://focus.finops.org). Any SaaS bill (GitHub, Elastic, …)
 * exported or reshaped into these columns can be imported.
 *
 * Deterministic and strict: every row is validated, nothing is guessed
 * (ambiguous dates, localised numbers and other currencies are rejected with
 * the line number), and an upload with any error stores nothing.
 *
 * Column → Sightline dimension:
 *   ChargePeriodStart (required)  → date (UTC day)
 *   ChargePeriodEnd               → multi-day charges are spread evenly over [start, end)
 *   BilledCost (required)         → unblended / net unblended metrics
 *   EffectiveCost                 → amortized / net amortized metrics (BilledCost when absent)
 *   BillingCurrency               → must equal the provider's currency
 *   ServiceName                   → service (provider name when absent)
 *   SubAccountId | BillingAccountId → account
 *   RegionId | RegionName         → region
 *   SkuId | ChargeDescription     → usage type
 *   ResourceId                    → resource ID
 *   Tags (JSON object)            → tags (usable by virtual tags, showback and tag filters)
 * Short aliases accepted for hand-made files: date, cost, currency, service,
 * account, region, usage_type, resource_id, tags.
 */
import { createHash } from "crypto";
import { TAG_KEY_RE } from "@/lib/cost-data/validate";
import { CsvError, parseCsv } from "./csv";

export const MAX_UPLOAD_BYTES = 10_000_000;
export const MAX_FILE_ROWS = 200_000;
/** Distinct (day, service, account, region, usage type, resource, tags) lines kept per provider per month. */
export const MAX_LINES_PER_MONTH = 50_000;
export const MAX_SPREAD_DAYS = 366;
const MAX_ERRORS = 25;
const MAX_ABS_COST = 1e9;
const MAX_TEXT = 512;

export class FocusImportError extends Error {
  constructor(
    message: string,
    readonly errors: string[] = [message]
  ) {
    super(message);
  }
}

/** [date, service, account, region, usage_type, resource_id, tags, billed, effective] */
export type StoredLine = [string, string, string, string, string, string, Record<string, string>, number, number];

type Field = "date" | "end" | "billed" | "effective" | "currency" | "service" | "account" | "billingAccount" | "region" | "regionName" | "sku" | "description" | "resource" | "tags";

/** Normalised header (lower case, letters and digits only) → field. */
const HEADER_MAP: Record<string, Field> = {
  chargeperiodstart: "date",
  date: "date",
  usagedate: "date",
  chargeperiodend: "end",
  billedcost: "billed",
  cost: "billed",
  effectivecost: "effective",
  billingcurrency: "currency",
  currency: "currency",
  servicename: "service",
  service: "service",
  subaccountid: "account",
  account: "account",
  accountid: "account",
  billingaccountid: "billingAccount",
  regionid: "region",
  region: "region",
  regionname: "regionName",
  skuid: "sku",
  usagetype: "sku",
  chargedescription: "description",
  resourceid: "resource",
  tags: "tags",
};

const normHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

export interface MonthPreview {
  month: string;
  lines: number;
  billed: number;
  effective: number;
  firstDate: string;
  lastDate: string;
  /** The file has no rows for some days at the start or end of this month. */
  partial: boolean;
}

export interface ParsedImport {
  sha256: string;
  rows: number;
  /** Rows whose charge period covered more than one day and were spread evenly. */
  spreadRows: number;
  billed: number;
  effective: number;
  months: MonthPreview[];
  topServices: { service: string; billed: number }[];
  columns: Record<string, string>;
  ignoredColumns: string[];
  warnings: string[];
  /** Aggregated lines per month (YYYY-MM), sorted. */
  lines: Map<string, StoredLine[]>;
}

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
const DAY = 86_400_000;
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;
const NUMBER_RE = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;

/** Parse an ISO 8601 date or date-time (UTC unless an offset is given) to epoch ms. */
export function parseFocusTime(v: string): number | null {
  const m = DATE_TIME_RE.exec(v.trim());
  if (!m) return null;
  const [, y, mo, d, hh = "00", mi = "00", ss = "00", zone] = m;
  if (Number(y) < 2000 || Number(y) > 2100) return null;
  const dayOnly = `${y}-${mo}-${d}`;
  const probe = new Date(`${dayOnly}T00:00:00Z`);
  if (Number.isNaN(probe.getTime()) || probe.toISOString().slice(0, 10) !== dayOnly) return null;
  if (Number(hh) > 23 || Number(mi) > 59 || Number(ss) > 59) return null;
  const z = !zone || zone === "Z" ? "Z" : zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone;
  const t = Date.parse(`${dayOnly}T${hh}:${mi}:${ss}${z}`);
  return Number.isNaN(t) ? null : t;
}

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

function cleanText(v: string, what: string, errs: string[], line: number): string {
  if (/[\u0000-\u001f\u007f]/.test(v)) errs.push(`Line ${line}: ${what} contains control characters`);
  return v.slice(0, MAX_TEXT);
}

function parseTags(v: string, line: number, errs: string[], skipped: { n: number }): Record<string, string> {
  if (!v.trim()) return {};
  let obj: unknown;
  try {
    obj = JSON.parse(v);
  } catch {
    errs.push(`Line ${line}: Tags must be a JSON object, e.g. {"team":"payments"}`);
    return {};
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    errs.push(`Line ${line}: Tags must be a JSON object, e.g. {"team":"payments"}`);
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, raw] of Object.entries(obj as Record<string, unknown>)) {
    if (raw === null || raw === undefined) continue;
    if (typeof raw === "object") {
      errs.push(`Line ${line}: tag "${k.slice(0, 40)}" must be a string, number or boolean`);
      continue;
    }
    const val = String(raw);
    if (!TAG_KEY_RE.test(k) || val.length > 256 || /[\u0000-\u001f]/.test(val)) {
      skipped.n++;
      continue;
    }
    out[k] = val;
  }
  return Object.keys(out).length > 50 ? (errs.push(`Line ${line}: at most 50 tags per row`), {}) : out;
}

function sortedTagsKey(t: Record<string, string>): string {
  return JSON.stringify(Object.keys(t).sort().map((k) => [k, t[k]]));
}

/**
 * Validate and aggregate a FOCUS-style CSV for one provider. Throws
 * FocusImportError (with up to 25 line-numbered errors) when anything is
 * wrong; on success nothing has been stored yet.
 */
export function parseFocusCsv(text: string, provider: { name: string; currency: string }, opts: { spread?: boolean } = {}): ParsedImport {
  const spread = opts.spread ?? true;
  if (Buffer.byteLength(text, "utf8") > MAX_UPLOAD_BYTES) throw new FocusImportError(`The file is too large (${MAX_UPLOAD_BYTES / 1_000_000} MB max)`);
  let table;
  try {
    table = parseCsv(text, MAX_FILE_ROWS);
  } catch (e) {
    if (e instanceof CsvError) throw new FocusImportError(e.message);
    throw e;
  }
  const col: Partial<Record<Field, number>> = {};
  const columns: Record<string, string> = {};
  const ignoredColumns: string[] = [];
  table.header.forEach((h, i) => {
    const f = HEADER_MAP[normHeader(h)];
    if (!f) {
      if (h.trim()) ignoredColumns.push(h.trim().slice(0, 64));
      return;
    }
    if (col[f] !== undefined) throw new FocusImportError(`Column "${h}" duplicates "${table.header[col[f]!]}"`);
    col[f] = i;
    columns[f] = h.trim();
  });
  if (col.date === undefined) throw new FocusImportError("Missing the ChargePeriodStart column (or date)");
  if (col.billed === undefined) throw new FocusImportError("Missing the BilledCost column (or cost)");
  if (!table.rows.length) throw new FocusImportError("No data rows found");

  const errs: string[] = [];
  const skippedTags = { n: 0 };
  const acc = new Map<string, Map<string, StoredLine>>(); // month → key → line
  let spreadRows = 0;
  let missingEffective = 0;
  const cell = (cells: string[], f: Field) => (col[f] === undefined ? "" : (cells[col[f]!] ?? "").trim());

  for (const { line, cells } of table.rows) {
    if (errs.length >= MAX_ERRORS) break;
    const before = errs.length;
    const startT = parseFocusTime(cell(cells, "date"));
    if (startT === null) errs.push(`Line ${line}: ${columns.date} "${cell(cells, "date").slice(0, 40)}" is not an ISO 8601 date (YYYY-MM-DD or YYYY-MM-DDTHH:MM:SSZ)`);
    const endRaw = cell(cells, "end");
    const endT = endRaw ? parseFocusTime(endRaw) : null;
    if (endRaw && endT === null) errs.push(`Line ${line}: ${columns.end} "${endRaw.slice(0, 40)}" is not an ISO 8601 date`);
    const billedRaw = cell(cells, "billed");
    if (!NUMBER_RE.test(billedRaw)) errs.push(`Line ${line}: ${columns.billed} "${billedRaw.slice(0, 40)}" is not a plain number (no currency symbols or thousands separators)`);
    const effRaw = cell(cells, "effective");
    if (effRaw && !NUMBER_RE.test(effRaw)) errs.push(`Line ${line}: ${columns.effective} "${effRaw.slice(0, 40)}" is not a plain number`);
    const billed = Number(billedRaw);
    const effective = effRaw ? Number(effRaw) : billed;
    if (!effRaw) missingEffective++;
    if (Math.abs(billed) > MAX_ABS_COST || Math.abs(effective) > MAX_ABS_COST) errs.push(`Line ${line}: cost is outside ±${MAX_ABS_COST.toExponential()}`);
    const currency = cell(cells, "currency").toUpperCase();
    if (currency && currency !== provider.currency) errs.push(`Line ${line}: currency ${currency.slice(0, 8)} differs from the provider's currency ${provider.currency} (Sightline does not convert currencies)`);
    const service = cleanText(cell(cells, "service") || provider.name, "service", errs, line);
    const account = cleanText(cell(cells, "account") || cell(cells, "billingAccount"), "account", errs, line);
    const region = cleanText(cell(cells, "region") || cell(cells, "regionName"), "region", errs, line);
    const usage = cleanText(cell(cells, "sku") || cell(cells, "description"), "usage type", errs, line);
    const resource = cleanText(cell(cells, "resource"), "resource ID", errs, line);
    const tags = parseTags(cell(cells, "tags"), line, errs, skippedTags);

    let days = 1;
    if (startT !== null && endT !== null) {
      if (endT < startT) errs.push(`Line ${line}: ${columns.end} is before ${columns.date}`);
      else if (spread) {
        const startDay = Date.parse(`${isoDay(startT)}T00:00:00Z`);
        const endDay = Date.parse(`${isoDay(endT)}T00:00:00Z`);
        days = Math.max(1, Math.round((endDay - startDay) / DAY) + (endT > endDay ? 1 : 0));
        if (days > MAX_SPREAD_DAYS) errs.push(`Line ${line}: charge period is longer than ${MAX_SPREAD_DAYS} days`);
      }
    }
    if (errs.length > before || startT === null) continue;

    const startDay = Date.parse(`${isoDay(startT)}T00:00:00Z`);
    const perB = days > 1 ? r6(billed / days) : billed;
    const perE = days > 1 ? r6(effective / days) : effective;
    if (days > 1) spreadRows++;
    const tagsKey = sortedTagsKey(tags);
    for (let i = 0; i < days; i++) {
      const date = isoDay(startDay + i * DAY);
      // The last day takes the rounding remainder, so the row still sums to its exact cost.
      const b = i === days - 1 ? r6(billed - perB * (days - 1)) : perB;
      const e = i === days - 1 ? r6(effective - perE * (days - 1)) : perE;
      const month = date.slice(0, 7);
      let m = acc.get(month);
      if (!m) acc.set(month, (m = new Map()));
      const key = [date, service, account, region, usage, resource, tagsKey].join("\u0000");
      const cur = m.get(key);
      if (cur) {
        cur[7] += b;
        cur[8] += e;
      } else {
        if (m.size >= MAX_LINES_PER_MONTH) {
          throw new FocusImportError(`${month} has more than ${MAX_LINES_PER_MONTH.toLocaleString("en-GB")} distinct day/service/account/region/SKU/resource/tag lines. Pre-aggregate the export (for example drop ResourceId) and upload again.`);
        }
        m.set(key, [date, service, account, region, usage, resource, tags, b, e]);
      }
    }
  }
  if (errs.length) {
    const more = errs.length >= MAX_ERRORS ? ` (showing the first ${MAX_ERRORS})` : "";
    throw new FocusImportError(`The file has errors${more}; nothing was imported.`, errs);
  }

  const lines = new Map<string, StoredLine[]>();
  const months: MonthPreview[] = [];
  const services = new Map<string, number>();
  let billedTotal = 0;
  let effectiveTotal = 0;
  for (const month of [...acc.keys()].sort()) {
    const list = [...acc.get(month)!.values()]
      .map((l): StoredLine => {
        l[7] = r6(l[7]);
        l[8] = r6(l[8]);
        return l;
      })
      .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]) || b[7] - a[7]);
    lines.set(month, list);
    const dates = list.map((l) => l[0]);
    const firstDate = dates.reduce((a, b) => (a < b ? a : b));
    const lastDate = dates.reduce((a, b) => (a > b ? a : b));
    const monthEnd = isoDay(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0));
    const b = r6(list.reduce((s, l) => s + l[7], 0));
    const e = r6(list.reduce((s, l) => s + l[8], 0));
    billedTotal += b;
    effectiveTotal += e;
    for (const l of list) services.set(l[1], (services.get(l[1]) ?? 0) + l[7]);
    months.push({ month, lines: list.length, billed: b, effective: e, firstDate, lastDate, partial: firstDate !== `${month}-01` || lastDate !== monthEnd });
  }
  const warnings: string[] = [];
  if (col.effective === undefined) warnings.push("No EffectiveCost column: amortized metrics use BilledCost for this provider.");
  else if (missingEffective) warnings.push(`${missingEffective} row(s) have no EffectiveCost; BilledCost was used for them.`);
  if (skippedTags.n) warnings.push(`${skippedTags.n} tag(s) were skipped (key not a valid tag key, or value over 256 characters).`);
  for (const m of months) if (m.partial) warnings.push(`${m.month} is partial (${m.firstDate} to ${m.lastDate}). An upload replaces the whole month, so include every day you want kept.`);
  return {
    sha256: createHash("sha256").update(text).digest("hex"),
    rows: table.rows.length,
    spreadRows,
    billed: r6(billedTotal),
    effective: r6(effectiveTotal),
    months,
    topServices: [...services.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(([service, billed]) => ({ service, billed: r6(billed) })),
    columns,
    ignoredColumns: ignoredColumns.slice(0, 40),
    warnings,
    lines,
  };
}
