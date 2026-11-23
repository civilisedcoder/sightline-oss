/**
 * RFC 4180 CSV reader: quoted fields with embedded commas, quotes ("") and
 * newlines, CRLF or LF line endings, an optional UTF-8 BOM. Comma-delimited
 * only (FOCUS exports are comma-separated); anything malformed is an error,
 * never a guess.
 */
export class CsvError extends Error {}

export interface CsvTable {
  header: string[];
  /** Data rows with their 1-based physical line number (for error messages). */
  rows: { line: number; cells: string[] }[];
}

export function parseCsv(text: string, maxRows: number): CsvTable {
  const src = text.replace(/^\uFEFF/, "");
  const records: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let field = "";
  let inQuotes = false;
  let quotedField = false;
  let line = 1;
  let recordLine = 1;
  const endField = () => {
    cells.push(quotedField ? field : field.trim());
    field = "";
    quotedField = false;
  };
  const endRecord = () => {
    endField();
    if (!(cells.length === 1 && cells[0] === "")) {
      records.push({ line: recordLine, cells });
      if (records.length > maxRows + 1) throw new CsvError(`At most ${maxRows.toLocaleString("en-GB")} data rows per upload`);
    }
    cells = [];
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else {
        if (ch === "\n") line++;
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      if (field.trim() !== "") throw new CsvError(`Line ${line}: a quote appears in the middle of an unquoted field`);
      field = "";
      inQuotes = true;
      quotedField = true;
    } else if (ch === ",") endField();
    else if (ch === "\r" && src[i + 1] === "\n") continue;
    else if (ch === "\n" || ch === "\r") {
      endRecord();
      line++;
      recordLine = line;
    } else {
      if (quotedField && (ch === " " || ch === "\t")) continue;
      if (quotedField) throw new CsvError(`Line ${line}: unexpected text after a closing quote`);
      field += ch;
    }
  }
  if (inQuotes) throw new CsvError(`Line ${recordLine}: a quoted field is not closed`);
  if (field !== "" || cells.length) endRecord();
  if (!records.length) throw new CsvError("The file is empty");
  const [head, ...rows] = records;
  for (const r of rows) {
    if (r.cells.length !== head!.cells.length) throw new CsvError(`Line ${r.line}: expected ${head!.cells.length} columns, found ${r.cells.length}`);
  }
  return { header: head!.cells, rows };
}
