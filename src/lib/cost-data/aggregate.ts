import { GROUP_SEP, type CostDimension, type CostGroupTotal, type CostQuery, type CostQueryResult, type CostRow, type CostSource } from "./types";

export const OTHER_GROUP = "Other";

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** Every date in [start, end). */
export function datesInRange(start: string, end: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); t < Date.parse(`${end}T00:00:00Z`); t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/**
 * Deterministic shaping shared by every source: merge duplicate (date, group)
 * rows, keep the top `limit` groups by total and fold the rest into "Other".
 */
export function shapeResult(
  source: CostSource,
  q: CostQuery,
  rawRows: CostRow[],
  currency: string,
  warnings: string[] = [],
  extra: Partial<CostQueryResult> = {}
): CostQueryResult {
  const totals = new Map<string, number>();
  for (const r of rawRows) totals.set(r.group, (totals.get(r.group) ?? 0) + r.cost);
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const keep = new Set(ranked.slice(0, q.limit).map(([g]) => g));
  const folded = ranked.length > q.limit;

  const cell = new Map<string, number>();
  for (const r of rawRows) {
    const g = keep.has(r.group) ? r.group : OTHER_GROUP;
    const k = `${r.date}\u0000${g}`;
    cell.set(k, (cell.get(k) ?? 0) + r.cost);
  }
  const rows: CostRow[] = [...cell.entries()]
    .map(([k, cost]) => {
      const [date, group] = k.split("\u0000") as [string, string];
      return { date, group, cost: round(cost) };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || b.cost - a.cost);

  const groups: CostGroupTotal[] = ranked.slice(0, q.limit).map(([group, total]) => ({ group, total: round(total) }));
  if (folded) groups.push({ group: OTHER_GROUP, total: round(ranked.slice(q.limit).reduce((s, [, t]) => s + t, 0)) });
  const total = round(ranked.reduce((s, [, t]) => s + t, 0));
  return { source, query: q, currency, rows, groups, total, dates: datesInRange(q.start, q.end), warnings, ...extra };
}

function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v; // neutralise spreadsheet formulas
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function dimHeader(r: CostQueryResult, d: CostDimension): string {
  if (d === "tag") return `tag:${r.query.tagKey}`;
  if (d === "vtag") return `vtag:${r.query.vtag?.key ?? r.query.vtagId}`;
  return d;
}

export function costResultToCsv(r: CostQueryResult): string {
  const dims = [r.query.groupBy, ...(r.query.groupBy2 ? [r.query.groupBy2] : [])];
  const header = ["date", ...dims.map((d) => dimHeader(r, d)), `cost_${r.currency}`, "metric", "source"];
  const lines = [header.map(csvCell).join(",")];
  for (const row of r.rows) {
    const parts = dims.length === 2 ? splitGroup(row.group) : [row.group];
    lines.push([row.date, ...parts, row.cost.toFixed(6), r.query.metric, r.source].map(csvCell).join(","));
  }
  return lines.join("\n") + "\n";
}

/** "a · b" → ["a", "b"] (the folded "Other" group has no second part). */
export function splitGroup(g: string): [string, string] {
  const i = g.indexOf(GROUP_SEP);
  return i < 0 ? [g, ""] : [g.slice(0, i), g.slice(i + GROUP_SEP.length)];
}
