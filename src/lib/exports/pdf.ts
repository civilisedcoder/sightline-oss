/**
 * Minimal, dependency-free PDF 1.4 writer for Sightline exports: A4 pages,
 * the two standard Helvetica fonts (no embedding, WinAnsi encoding), text,
 * filled rectangles and lines. Content streams are Flate-compressed.
 *
 * Text outside WinAnsi is replaced with "?" so the file never carries bytes a
 * viewer can't map. Widths come from the Adobe AFM metrics for Helvetica and
 * Helvetica-Bold, so truncation and right-alignment are exact.
 */
import { deflateSync } from "node:zlib";

export const A4 = { width: 595.28, height: 841.89 } as const;

// AFM widths (1/1000 em) for code points 32..126.
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const HELV_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
/** Non-ASCII characters we map into WinAnsi: [byte, regular width, bold width]. */
const EXTRA: Record<string, [number, number, number]> = {
  "€": [0x80, 556, 556],
  "‘": [0x91, 222, 278],
  "’": [0x92, 222, 278],
  "“": [0x93, 333, 500],
  "”": [0x94, 333, 500],
  "•": [0x95, 350, 350],
  "–": [0x96, 556, 556],
  "—": [0x97, 1000, 1000],
  "…": [0x85, 1000, 1000],
  "£": [0xa3, 556, 556],
  "¥": [0xa5, 556, 556],
  "×": [0xd7, 584, 584],
  "·": [0xb7, 278, 278],
  "°": [0xb0, 400, 400],
  "±": [0xb1, 584, 584],
  "é": [0xe9, 556, 556],
  "è": [0xe8, 556, 556],
  "ü": [0xfc, 556, 611],
  "ö": [0xf6, 556, 611],
  "ä": [0xe4, 556, 556],
};

/** ASCII stand-ins for common symbols WinAnsi lacks (UI copy uses "→"). */
const SUBSTITUTE: Record<string, string> = { "→": "->", "←": "<-", "≈": "~", "≥": ">=", "≤": "<=", "✓": "OK", "\u00a0": " " };

/** WinAnsi bytes for a string (unmappable characters become "?"). */
export function encodeWinAnsi(s: string): number[] {
  const out: number[] = [];
  const text = [...s.normalize("NFC")].map((ch) => SUBSTITUTE[ch] ?? ch).join("");
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c >= 32 && c <= 126) out.push(c);
    else if (EXTRA[ch]) out.push(EXTRA[ch][0]);
    else if (c === 9 || c === 10 || c === 13) out.push(32);
    else out.push(63);
  }
  return out;
}

const BYTE_WIDTH = new Map<number, [number, number]>(Object.values(EXTRA).map(([b, r, bo]) => [b, [r, bo]]));

/** Width of `s` in points at `size`. */
export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (const b of encodeWinAnsi(s)) {
    if (b >= 32 && b <= 126) w += (bold ? HELV_BOLD : HELV)[b - 32]!;
    else w += BYTE_WIDTH.get(b)?.[bold ? 1 : 0] ?? 556;
  }
  return (w * size) / 1000;
}

/** Cut `s` to fit `max` points, adding "..." when shortened. */
export function fitText(s: string, max: number, size: number, bold = false): string {
  if (textWidth(s, size, bold) <= max) return s;
  const chars = [...s];
  while (chars.length && textWidth(chars.join("") + "...", size, bold) > max) chars.pop();
  return chars.length ? chars.join("") + "..." : "";
}

/** Greedy word wrap to lines of at most `max` points (long words are cut). */
export function wrapText(s: string, max: number, size: number, bold = false): string[] {
  const lines: string[] = [];
  for (const para of s.split(/\r?\n/)) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, size, bold) <= max) line = next;
      else {
        if (line) lines.push(line);
        line = textWidth(word, size, bold) <= max ? word : fitText(word, max, size, bold);
      }
    }
    lines.push(line);
  }
  return lines;
}

function pdfString(s: string): string {
  let out = "(";
  for (const b of encodeWinAnsi(s)) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) out += "\\" + String.fromCharCode(b);
    else if (b < 32 || b > 126) out += "\\" + b.toString(8).padStart(3, "0");
    else out += String.fromCharCode(b);
  }
  return out + ")";
}

export type Rgb = [number, number, number];
const n = (v: number) => (Math.round(v * 100) / 100).toString();
const rgb = (c: Rgb) => c.map((v) => n(v)).join(" ");

export interface TextOpts {
  size?: number;
  bold?: boolean;
  color?: Rgb;
  align?: "left" | "right";
}

export class PdfDocument {
  private pages: string[][] = [];
  constructor(private readonly info: { title: string; createdAt: Date }) {
    this.addPage();
  }

  get pageCount() {
    return this.pages.length;
  }

  addPage() {
    this.pages.push([]);
  }

  private get ops() {
    return this.pages[this.pages.length - 1]!;
  }

  /** Text at (x, y) where y is measured from the TOP of the page (baseline). */
  text(x: number, y: number, s: string, o: TextOpts = {}) {
    const size = o.size ?? 10;
    const left = o.align === "right" ? x - textWidth(s, size, o.bold) : x;
    this.ops.push(`BT /${o.bold ? "F2" : "F1"} ${n(size)} Tf ${rgb(o.color ?? [0.1, 0.1, 0.12])} rg ${n(left)} ${n(A4.height - y)} Td ${pdfString(s)} Tj ET`);
  }

  /** Filled rectangle; (x, y) is the top-left corner in top-down coordinates. */
  rect(x: number, y: number, w: number, h: number, color: Rgb) {
    if (w <= 0 || h <= 0) return;
    this.ops.push(`${rgb(color)} rg ${n(x)} ${n(A4.height - y - h)} ${n(w)} ${n(h)} re f`);
  }

  line(x1: number, y1: number, x2: number, y2: number, color: Rgb = [0.8, 0.8, 0.82], width = 0.5) {
    this.ops.push(`${rgb(color)} RG ${n(width)} w ${n(x1)} ${n(A4.height - y1)} m ${n(x2)} ${n(A4.height - y2)} l S`);
  }

  /** Serialise. `footer` is drawn on every page with its 1-based number. */
  toBuffer(footer?: (page: number, of: number) => string): Buffer {
    const total = this.pages.length;
    const objects: (string | Buffer)[] = [];
    const add = (body: string | Buffer) => objects.push(body) as number; // returns object number
    const date = this.info.createdAt.toISOString().replace(/[-:T]/g, "").slice(0, 14);
    add("<< /Type /Catalog /Pages 2 0 R >>");
    add(""); // Pages, filled in below
    add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    add(`<< /Title ${pdfString(this.info.title)} /Producer (Sightline) /CreationDate (D:${date}Z) >>`);
    const kids: number[] = [];
    this.pages.forEach((ops, i) => {
      const all = [...ops];
      if (footer) {
        const s = footer(i + 1, total);
        all.push(`BT /F1 8 Tf 0.45 0.45 0.5 rg ${n(40)} ${n(24)} Td ${pdfString(s)} Tj ET`);
      }
      const data = deflateSync(Buffer.from(all.join("\n"), "latin1"));
      const content = add(Buffer.concat([Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream", "latin1")]));
      kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.width} ${A4.height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${content} 0 R >>`));
    });
    objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;

    const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
    let offset = chunks[0]!.length;
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(offset);
      const buf = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), typeof body === "string" ? Buffer.from(body, "latin1") : body, Buffer.from("\nendobj\n", "latin1")]);
      chunks.push(buf);
      offset += buf.length;
    });
    const xref = [`xref\n0 ${objects.length + 1}\n`, "0000000000 65535 f \n", ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)].join("");
    chunks.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${offset}\n%%EOF\n`, "latin1"));
    return Buffer.concat(chunks);
  }
}
