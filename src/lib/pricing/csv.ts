/**
 * Streaming CSV reader for AWS Price List offer files (index.csv).
 *
 * Offer files are large (the EC2 file for one region is ~200-300 MB), so
 * nothing is buffered beyond the current record: bytes are decoded chunk by
 * chunk and each record is handed to `onRow` as soon as it is complete.
 * Handles RFC 4180 quoting ("" escapes, quoted commas and newlines).
 *
 * Layout: five "key","value" metadata lines (FormatVersion, Disclaimer,
 * Publication Date, Version, OfferCode), then the header row, then rows.
 */
import { createHash } from "node:crypto";

export interface OfferMeta {
  formatVersion?: string;
  publicationDate?: string;
  version?: string;
  offerCode?: string;
}

export interface CsvStats {
  bytes: number;
  rows: number;
  sha256: string;
  meta: OfferMeta;
}

export class CsvLimitError extends Error {}

const META_KEYS: Record<string, keyof OfferMeta> = { FormatVersion: "formatVersion", "Publication Date": "publicationDate", Version: "version", OfferCode: "offerCode" };

/**
 * Parse an offer CSV from a byte stream. `onRow` receives each data row as a
 * header → value lookup (only call get() for the columns you need).
 * Throws CsvLimitError past `maxBytes`.
 */
export async function readOfferCsv(
  chunks: AsyncIterable<Uint8Array>,
  onRow: (get: (column: string) => string) => void,
  opts: { maxBytes?: number } = {}
): Promise<CsvStats> {
  const maxBytes = opts.maxBytes ?? 1_500_000_000;
  const hash = createHash("sha256");
  const decoder = new TextDecoder("utf-8");
  const meta: OfferMeta = {};
  let header: Map<string, number> | null = null;
  let preamble = 0;
  let bytes = 0;
  let rows = 0;

  let field = "";
  let record: string[] = [];
  let inQuotes = false;
  let quotePending = false; // saw a quote inside a quoted field: either "" or the closing quote

  const endRecord = () => {
    record.push(field);
    field = "";
    const r = record;
    record = [];
    if (r.length === 1 && r[0] === "") return; // blank line
    if (!header) {
      if (preamble < 5 && r.length === 2 && META_KEYS[r[0]!] !== undefined) {
        meta[META_KEYS[r[0]!]!] = r[1];
        preamble++;
        return;
      }
      if (preamble < 5 && r.length === 2) {
        preamble++; // Disclaimer and any other metadata line
        return;
      }
      header = new Map(r.map((h, i) => [h, i]));
      return;
    }
    rows++;
    const h = header;
    onRow((col) => {
      const i = h.get(col);
      return i === undefined ? "" : (r[i] ?? "");
    });
  };

  const consume = (text: string) => {
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (quotePending) {
        quotePending = false;
        if (c === 34) {
          // "" → literal quote
          field += text.slice(start, i);
          start = i; // keep this quote char
          continue;
        }
        inQuotes = false; // previous quote closed the field
      }
      if (inQuotes) {
        if (c === 34) {
          field += text.slice(start, i);
          start = i + 1;
          quotePending = true;
        }
        continue;
      }
      if (c === 34) {
        field += text.slice(start, i);
        start = i + 1;
        inQuotes = true;
      } else if (c === 44) {
        record.push(field + text.slice(start, i));
        field = "";
        start = i + 1;
      } else if (c === 10) {
        field += text.slice(start, i);
        start = i + 1;
        endRecord();
      } else if (c === 13) {
        field += text.slice(start, i);
        start = i + 1;
      }
    }
    field += text.slice(start);
  };

  for await (const chunk of chunks) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new CsvLimitError(`offer file larger than ${Math.round(maxBytes / 1e6)} MB`);
    hash.update(chunk);
    consume(decoder.decode(chunk, { stream: true }));
  }
  consume(decoder.decode());
  if (quotePending) inQuotes = false;
  if (field !== "" || record.length) endRecord();
  if (!header) throw new Error("offer file has no header row");
  return { bytes, rows, sha256: hash.digest("hex"), meta };
}
