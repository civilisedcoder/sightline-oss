/**
 * Render an export snapshot as an A4 PDF: per section a heading, the range,
 * metric and data source, totals, a daily stacked bar chart (reports), and a
 * table. Every figure comes from the snapshot, so the PDF matches the share
 * page and the in-app numbers at the moment it was generated.
 */
import { A4, fitText, PdfDocument, textWidth, wrapText, type Rgb } from "./pdf";
import { formatMoney, formatUnitMoney, metricLabel, sourceLabel, type ReportSection, type Section, type ShowbackSection, type Snapshot, type UnitCostSection, type GrossMarginSection } from "./snapshot";

const M = 40;
const W = A4.width - 2 * M;
const BOTTOM = A4.height - 48;
const INK: Rgb = [0.1, 0.1, 0.12];
const MUTED: Rgb = [0.42, 0.42, 0.47];
const WARN: Rgb = [0.6, 0.35, 0.0];
export const PALETTE: Rgb[] = [
  [0.23, 0.47, 0.85],
  [0.95, 0.55, 0.2],
  [0.3, 0.68, 0.45],
  [0.6, 0.4, 0.8],
  [0.88, 0.35, 0.4],
  [0.62, 0.62, 0.66],
];

class Layout {
  y = M;
  constructor(readonly doc: PdfDocument) {}
  need(h: number) {
    if (this.y + h > BOTTOM) {
      this.doc.addPage();
      this.y = M;
    }
  }
  para(s: string, o: { size?: number; bold?: boolean; color?: Rgb; gap?: number } = {}) {
    const size = o.size ?? 9;
    for (const line of wrapText(s, W, size, o.bold)) {
      this.need(size + 4);
      this.y += size + 3;
      this.doc.text(M, this.y, line, { size, bold: o.bold, color: o.color ?? INK });
    }
    this.y += o.gap ?? 2;
  }
}

type Col = { label: string; width: number; align?: "left" | "right" };

function table(l: Layout, cols: Col[], rows: string[][], opts: { boldLast?: boolean } = {}) {
  const size = 8.5;
  const rowH = 13;
  const header = () => {
    l.need(rowH * 2);
    let x = M;
    l.y += rowH;
    for (const c of cols) {
      l.doc.text(c.align === "right" ? x + c.width - 4 : x + 4, l.y - 3, c.label, { size, bold: true, color: MUTED, align: c.align });
      x += c.width;
    }
    l.doc.line(M, l.y, M + W, l.y);
  };
  header();
  rows.forEach((row, ri) => {
    if (l.y + rowH > BOTTOM) {
      l.doc.addPage();
      l.y = M;
      header();
    }
    l.y += rowH;
    const bold = opts.boldLast && ri === rows.length - 1;
    let x = M;
    row.forEach((cell, i) => {
      const c = cols[i]!;
      const s = fitText(cell, c.width - 8, size, bold);
      l.doc.text(c.align === "right" ? x + c.width - 4 : x + 4, l.y - 3, s, { size, bold, align: c.align });
      x += c.width;
    });
    l.doc.line(M, l.y, M + W, l.y, [0.9, 0.9, 0.92], 0.3);
  });
  l.y += 6;
}

function chart(l: Layout, s: ReportSection) {
  const { dates, series } = s.chart;
  if (!dates.length || !series.length) return;
  const H = 120;
  l.need(H + 40);
  const top = l.y + 8;
  const left = M + 52;
  const width = W - 52;
  const stacks = dates.map((_, j) => series.reduce((sum, se) => sum + Math.max(0, se.values[j] ?? 0), 0));
  const max = Math.max(...stacks, 0);
  const negatives = series.some((se) => se.values.some((v) => v < 0));
  l.doc.line(left, top + H, left + width, top + H, MUTED, 0.5);
  l.doc.text(left - 4, top + 6, formatMoney(max, s.currency, 0), { size: 7, color: MUTED, align: "right" });
  l.doc.text(left - 4, top + H, formatMoney(0, s.currency, 0), { size: 7, color: MUTED, align: "right" });
  l.doc.line(left, top, left + width, top, [0.92, 0.92, 0.94], 0.3);
  const slot = width / dates.length;
  const bar = Math.max(0.6, slot * 0.78);
  if (max > 0) {
    dates.forEach((_, j) => {
      let base = top + H;
      series.forEach((se, i) => {
        const v = Math.max(0, se.values[j] ?? 0);
        const h = (v / max) * H;
        if (h <= 0) return;
        base -= h;
        l.doc.rect(left + j * slot + (slot - bar) / 2, base, bar, h, PALETTE[Math.min(i, PALETTE.length - 1)]!);
      });
    });
  }
  l.doc.text(left, top + H + 10, dates[0]!, { size: 7, color: MUTED });
  l.doc.text(left + width, top + H + 10, dates[dates.length - 1]!, { size: 7, color: MUTED, align: "right" });
  l.y = top + H + 14;
  // Legend
  let x = M;
  l.y += 10;
  series.forEach((se, i) => {
    const label = fitText(se.name, 110, 7.5);
    const w = 12 + textWidth(label, 7.5) + 12;
    if (x + w > M + W) {
      x = M;
      l.y += 11;
    }
    l.doc.rect(x, l.y - 7, 8, 8, PALETTE[Math.min(i, PALETTE.length - 1)]!);
    l.doc.text(x + 11, l.y, label, { size: 7.5 });
    x += w;
  });
  l.y += 6;
  if (negatives) l.para("Credits and refunds (negative costs) are included in the totals and table but not drawn in the chart.", { size: 7.5, color: MUTED });
}

const pct = (v: number, total: number) => (total ? `${((v / total) * 100).toFixed(1)}%` : "-");

function reportBlock(l: Layout, s: ReportSection) {
  l.para(`${s.rangeLabel}: ${s.start} to ${s.end} (end exclusive) · ${metricLabel(s.metric)} cost · grouped by ${s.groupBy} · ${sourceLabel(s.source)}`, { size: 8.5, color: MUTED });
  if (s.description) l.para(s.description, { size: 8.5 });
  l.para(`Total ${formatMoney(s.total, s.currency)}`, { size: 11, bold: true });
  if (s.forecast) l.para(`Month-end forecast for ${s.forecast.month}: ${formatMoney(s.forecast.monthEnd, s.currency)} (80% range ${formatMoney(s.forecast.low, s.currency)} to ${formatMoney(s.forecast.high, s.currency)}; ${formatMoney(s.forecast.actualToDate, s.currency)} actual to date).`, { size: 8.5 });
  chart(l, s);
  const rows = s.groups.map((g) => [g.group, formatMoney(g.total, s.currency), pct(g.total, s.total)]);
  rows.push(["Total", formatMoney(s.total, s.currency), s.total ? "100.0%" : "-"]);
  table(l, [{ label: "Group", width: W - 170 }, { label: "Cost", width: 110, align: "right" }, { label: "Share", width: 60, align: "right" }], rows, { boldLast: true });
  if (s.notes?.length) {
    l.para("Notes", { size: 9, bold: true });
    for (const n of s.notes) l.para(`${n.date}: ${n.text}`, { size: 8.5 });
  }
  if (s.customProviders?.length) l.para(`Includes custom provider imports: ${s.customProviders.join(", ")}.`, { size: 8, color: MUTED });
  if (s.aiSpend) l.para(`Includes AI spend ${formatMoney(s.aiSpend.total, s.currency)} (${s.aiSpend.providers.join(", ")}), reconciled across billing, gateway and telemetry; Bedrock is counted from the AWS bill only.`, { size: 8, color: MUTED });
}

function unitBlock(l: Layout, s: UnitCostSection) {
  l.para(`Last 30 days: ${s.start} to ${s.end} (end exclusive) · unblended cost per ${s.unit} · ${sourceLabel(s.source)}`, { size: 8.5, color: MUTED });
  l.para(s.total.unitCost === null ? `No ${s.unit} values in this window, so no cost per ${s.unit}.` : `${formatUnitMoney(s.total.unitCost, s.currency)} per ${s.unit} (${formatMoney(s.total.cost, s.currency)} over ${s.total.value.toLocaleString("en-US")} ${s.unit}s)`, { size: 11, bold: true });
  if (s.monthly.length) table(l, [{ label: "Month", width: W - 300 }, { label: "Cost", width: 100, align: "right" }, { label: `${s.unit}s`, width: 100, align: "right" }, { label: `Per ${s.unit}`, width: 100, align: "right" }], s.monthly.map((m) => [m.period, formatMoney(m.cost, s.currency), m.value.toLocaleString("en-US"), m.unitCost === null ? "-" : formatUnitMoney(m.unitCost, s.currency)]));
  if (s.missingDays) l.para(`${s.missingDays} day(s) had cost but no ${s.unit} value and are left out of the cost per ${s.unit}.`, { size: 8, color: WARN });
  if (s.demoPoints) l.para(`Sample ${s.unit} values (no values uploaded yet).`, { size: 8, color: WARN });
}

function marginBlock(l: Layout, s: GrossMarginSection) {
  const pct = (v: number | null) => (v === null ? "-" : `${v.toFixed(1)}%`);
  l.para(`Last 30 days: ${s.start} to ${s.end} (end exclusive) · revenue − unblended cost · ${s.scope} · ${sourceLabel(s.source)}`, { size: 8.5, color: MUTED });
  l.para(`Gross margin ${formatMoney(s.total.margin, s.currency)} (${pct(s.total.marginPct)}) on ${formatMoney(s.total.revenue, s.currency)} revenue, ${formatMoney(s.total.cost, s.currency)} cost`, { size: 11, bold: true });
  if (s.monthly.length) table(l, [{ label: "Month", width: W - 360 }, { label: "Revenue", width: 90, align: "right" }, { label: "Cost", width: 90, align: "right" }, { label: "Margin", width: 90, align: "right" }, { label: "Margin %", width: 90, align: "right" }], s.monthly.map((m) => [m.period, formatMoney(m.revenue, s.currency), formatMoney(m.cost, s.currency), formatMoney(m.margin, s.currency), pct(m.marginPct)]));
  if (s.missingDays) l.para(`${s.missingDays} day(s) had cost but no revenue value and are left out.`, { size: 8, color: WARN });
  if (s.demoPoints) l.para("Sample revenue values (no values uploaded yet).", { size: 8, color: WARN });
}

function showbackBlock(l: Layout, s: ShowbackSection) {
  l.para(`Last month: ${s.start} to ${s.end} (end exclusive) · teams from virtual tag "${s.vtagKey}" · ${sourceLabel(s.source)}`, { size: 8.5, color: MUTED });
  l.para(`Total ${formatMoney(s.total, s.currency)}${s.reconciled ? " (reconciled to the cent)" : " (does NOT reconcile; check the policy)"}`, { size: 11, bold: true, color: s.reconciled ? INK : WARN });
  const rows = s.lines.map((x) => [x.team, formatMoney(x.direct, s.currency), formatMoney(x.shared, s.currency), formatMoney(x.total, s.currency)]);
  for (const u of s.unassigned) rows.push([`Unassigned: ${u.value}`, formatMoney(u.cost, s.currency), formatMoney(0, s.currency), formatMoney(u.cost, s.currency)]);
  rows.push(["Total", "", "", formatMoney(s.total, s.currency)]);
  table(l, [{ label: "Team", width: W - 300 }, { label: "Direct", width: 100, align: "right" }, { label: "Shared", width: 100, align: "right" }, { label: "Total", width: 100, align: "right" }], rows, { boldLast: true });
}

function section(l: Layout, s: Section) {
  l.need(60);
  l.y += 10;
  l.para(s.title, { size: 13, bold: true });
  if (s.kind === "error") return l.para(s.message, { size: 9, color: WARN });
  if (s.kind === "report") reportBlock(l, s);
  else if (s.kind === "unit-cost") unitBlock(l, s);
  else if (s.kind === "gross-margin") marginBlock(l, s);
  else showbackBlock(l, s);
  for (const w of s.warnings.slice(0, 5)) l.para(`Note: ${w}`, { size: 7.5, color: WARN });
}

export function snapshotToPdf(snap: Snapshot): Buffer {
  const generated = new Date(snap.generatedAt);
  const doc = new PdfDocument({ title: snap.title, createdAt: generated });
  const l = new Layout(doc);
  doc.text(M, l.y, "SIGHTLINE", { size: 8, bold: true, color: MUTED });
  l.y += 6;
  l.para(snap.title, { size: 18, bold: true });
  const stamp = `${snap.generatedAt.slice(0, 16).replace("T", " ")} UTC`;
  l.para(`${snap.kind === "dashboard" ? "Dashboard" : "Report"} snapshot generated ${stamp}. Figures are as of that time and do not update.`, { size: 8.5, color: MUTED });
  if (snap.demo) l.para("Contains Sightline sample data, not a real bill.", { size: 9, bold: true, color: WARN });
  if (!snap.sections.length) l.para("This dashboard has no widgets.", { size: 9, color: MUTED });
  for (const s of snap.sections) section(l, s);
  return doc.toBuffer((p, of) => `${fitText(snap.title, 300, 8)} · generated ${stamp} · page ${p} of ${of}`);
}

/** Safe download name: letters, digits, dash; never empty. */
export function pdfFilename(title: string, at: string): string {
  const base = title.normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").toLowerCase().slice(0, 60) || "sightline-export";
  return `${base}-${at.slice(0, 10)}.pdf`;
}
