/**
 * Markdown PR comment for a plan cost estimate. One comment per PR, found
 * again by COMMENT_MARKER and updated in place. Only resource addresses and
 * the priced attributes (types, sizes, classes) are echoed: never other plan
 * values, which can hold secrets.
 */
import { HOURS_PER_MONTH } from "@/lib/billing/service-prices";
import { PLAN_PRICES_CHECKED } from "@/lib/billing/plan-cost-prices";
import type { PlanCostReport, ResourceEstimate } from "./types";

/**
 * A markdown link-reference definition: invisible on both GitHub and Bitbucket
 * (Bitbucket shows raw HTML comments as text).
 */
export const COMMENT_MARKER = "[//]: # (sightline:terraform-plan-cost)";

/** One comment per PR, or one per titled Terraform root when `title` is set. */
export function commentMarker(title?: string): string {
  const slug = (title ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  return slug ? `[//]: # (sightline:terraform-plan-cost:${slug})` : COMMENT_MARKER;
}
const MAX_ROWS = 50;
/** GitHub's comment limit is 65,536 characters; Bitbucket's is similar. Stay well under. */
const MAX_CHARS = 60000;

export function money(amount: number, currency: string): string {
  const sym = currency === "GBP" ? "£" : currency === "USD" ? "$" : currency === "EUR" ? "€" : `${currency} `;
  const abs = Math.abs(amount);
  const s = abs.toLocaleString(currency === "GBP" ? "en-GB" : "en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${amount < 0 ? "-" : ""}${sym}${s}`;
}

export function signed(amount: number, currency: string): string {
  const r = Math.round(amount * 100) / 100;
  if (r === 0) return money(0, currency);
  return r > 0 ? `+${money(r, currency)}` : money(r, currency);
}

/** Escape text for a markdown table cell / inline code. */
function cell(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/`/g, "'").replace(/[\r\n]+/g, " ");
}

function code(s: string): string {
  return "`" + cell(s) + "`";
}

const ACTION_LABEL: Record<string, string> = { create: "create", delete: "destroy", update: "update", replace: "replace", "no-op": "no change" };

function pct(r: PlanCostReport): string {
  if (r.beforeMonthly <= 0) return "";
  const p = (r.deltaMonthly / r.beforeMonthly) * 100;
  return ` (${p > 0 ? "+" : ""}${p.toFixed(1)}%)`;
}

export interface RenderOptions {
  /** Optional threshold in display currency; shown when the check fails on it. */
  failOnIncrease?: number;
  thresholdBreached?: boolean;
  /** Short context line, e.g. "Terraform root `infra/prod`". */
  title?: string;
  /** Use <details>/<sub> (GitHub). Bitbucket Cloud markdown has no HTML, so it gets plain headings. Default true. */
  html?: boolean;
}

export function renderComment(r: PlanCostReport, o: RenderOptions = {}): string {
  const c = r.currency;
  const html = o.html !== false;
  const lines: string[] = [commentMarker(o.title), ""];
  lines.push(`## 💷 Sightline cost estimate${o.title ? ` · ${cell(o.title)}` : ""}`);
  lines.push("");
  // Zero-change updates (tags, names...) are counted, not listed, to keep the table to what moves the bill.
  const costed = r.changes.filter(
    (x) => x.deltaMonthly !== undefined && (Math.round(x.deltaMonthly * 100) !== 0 || (x.action !== "update" && (x.before?.kind === "priced" || x.after?.kind === "priced")))
  );
  const noImpact = r.changes.filter((x) => x.deltaMonthly !== undefined && !costed.includes(x));
  const unpriced = r.changes.filter((x) => x.deltaMonthly === undefined);

  if (!r.changes.length) {
    lines.push("This plan changes no resources, so there is no cost impact.");
  } else {
    const dir = r.deltaMonthly > 0.005 ? "increase" : r.deltaMonthly < -0.005 ? "decrease" : "no change";
    lines.push(`**Monthly cost ${dir}: ${signed(r.deltaMonthly, c)}**${pct(r)} for the priced resources this PR changes (${money(r.beforeMonthly, c)} → ${money(r.afterMonthly, c)}).`);
    if (unpriced.length) lines.push(`⚠️ ${unpriced.length} changed resource${unpriced.length === 1 ? " is" : "s are"} **not priced** (listed below), so the real change may differ.`);
    if (o.thresholdBreached && o.failOnIncrease !== undefined) lines.push(`❌ The increase is above this repo's threshold of ${money(o.failOnIncrease, c)}/month, so this check fails.`);
  }
  lines.push("");

  if (costed.length) {
    lines.push("| Resource | Action | Before | After | Monthly change | Confidence |");
    lines.push("|---|---|--:|--:|--:|---|");
    const sorted = [...costed].sort((a, b) => Math.abs(b.deltaMonthly ?? 0) - Math.abs(a.deltaMonthly ?? 0));
    for (const x of sorted.slice(0, MAX_ROWS)) {
      lines.push(`| ${code(x.address)} | ${ACTION_LABEL[x.action]} | ${x.action === "create" ? "–" : money(x.beforeMonthly ?? 0, c)} | ${x.action === "delete" ? "–" : money(x.afterMonthly ?? 0, c)} | ${signed(x.deltaMonthly ?? 0, c)} | ${x.confidence ?? "–"} |`);
    }
    if (sorted.length > MAX_ROWS) lines.push(`| …and ${sorted.length - MAX_ROWS} more | | | | | |`);
    lines.push("");
    lines.push(html ? "<details><summary>How each figure was worked out</summary>" : "#### How each figure was worked out", "");
    for (const x of sorted.slice(0, MAX_ROWS)) lines.push(...breakdown(x, r));
    if (html) lines.push("</details>", "");
  }

  if (unpriced.length) {
    lines.push(`### Not priced (${unpriced.length})`);
    lines.push("Sightline only prices what it can back with a verified AWS list price. These are left out of the totals:", "");
    for (const x of unpriced.slice(0, MAX_ROWS)) lines.push(`- ${code(x.address)} (${ACTION_LABEL[x.action]}): ${cell(x.notes.join("; ") || "not priced")}`);
    if (unpriced.length > MAX_ROWS) lines.push(`- …and ${unpriced.length - MAX_ROWS} more`);
    lines.push("");
  }
  if (noImpact.length) lines.push(`${noImpact.length} other changed resource${noImpact.length === 1 ? " has" : "s have"} no cost impact (no direct charge, such as IAM or security groups, or a change that doesn't affect the price).`, "");

  if (r.projectBeforeMonthly || r.projectAfterMonthly) {
    lines.push(`Priced monthly cost of everything in this plan: ${money(r.projectBeforeMonthly, c)} → ${money(r.projectAfterMonthly, c)}${r.unpricedResources ? ` (${r.unpricedResources} resource${r.unpricedResources === 1 ? "" : "s"} not priced)` : ""}.`, "");
  }

  const fx = c === "USD" ? "" : ` Converted at 1 USD = ${r.fxRate} ${c} (the rate you configured).`;
  const foot = (t: string) => (html ? `<sub>${t}</sub>` : `_${t}_`);
  lines.push(
    foot(`AWS On-Demand list prices in USD (${r.pricing?.source === "synced" ? `AWS Price List as of ${r.pricing.asOf}, synced price version ${r.pricing.version}` : `Sightline's verified tables, ${PLAN_PRICES_CHECKED}`}), ${HOURS_PER_MONTH} hours a month, region${r.regions.length === 1 ? "" : "s"} ${r.regions.length ? r.regions.join(", ") : "n/a"}.${fx} Excludes discounts (Savings Plans, RIs, credits), tax and usage-based charges. ` +
      `Generated read-only from \`terraform show -json\` in your CI: Sightline never applies or merges anything.`)
  );
  for (const w of r.warnings) lines.push("", `> ${cell(w)}`);
  let out = lines.join("\n");
  if (out.length > MAX_CHARS) out = out.slice(0, MAX_CHARS - 200) + "\n\n…comment truncated (too many resources). See the job summary for the full report.\n";
  return out;
}

function breakdown(x: ResourceEstimate, r: PlanCostReport): string[] {
  const out = [`**${code(x.address)}** (${ACTION_LABEL[x.action]}${x.region ? `, ${x.region}` : ""})`];
  for (const n of x.notes) out.push(`- ${cell(n)}`);
  const caveats = new Set<string>();
  const side = (label: string, o: ResourceEstimate["before"]) => {
    if (!o || o.kind !== "priced") return;
    const parts = o.components.map((p) => `${cell(p.label)} ${money(p.monthlyUsd * r.fxRate, r.currency)}`).join(" + ");
    out.push(`- ${label}: ${parts}`);
    o.caveats.forEach((cv) => caveats.add(cv));
  };
  side("Before", x.before);
  side("After", x.after);
  for (const cv of caveats) out.push(`- _Caveat:_ ${cell(cv)}`);
  out.push("");
  return out;
}

/** Plain-text one-liner for logs. */
export function summaryLine(r: PlanCostReport): string {
  return `Sightline plan cost: ${signed(r.deltaMonthly, r.currency)}/month (${money(r.beforeMonthly, r.currency)} → ${money(r.afterMonthly, r.currency)}), ${r.changes.length} changed, ${r.unpricedChanges} not priced`;
}
