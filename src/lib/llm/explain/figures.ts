/**
 * Post-check: every currency figure in an LLM explanation must equal one of
 * the opportunity's deterministic values (in the same currency). Anything else
 * — invented savings, re-derived totals, converted currencies — is stripped
 * and flagged. The LLM never gets to change the numbers.
 */

import type { CostEconomics } from "@/lib/scan-engine/cost-opportunity";
import type { Explanation } from "./schema";

export const REMOVED_FIGURE = "[figure removed]";

export interface RemovedFigure {
  field: string;
  text: string;
  reason: "unknown-value" | "currency-mismatch";
}

export interface FigureCheck {
  status: "passed" | "stripped";
  /** Figures found and matched to deterministic values. */
  matched: string[];
  removed: RemovedFigure[];
  allowed: { currency: string; values: number[] };
}

const SYMBOL_TO_CODE: Record<string, string> = { "£": "GBP", $: "USD", "€": "EUR" };
const WORD_TO_CODE: Record<string, string> = {
  gbp: "GBP",
  usd: "USD",
  eur: "EUR",
  pound: "GBP",
  pounds: "GBP",
  dollar: "USD",
  dollars: "USD",
  euro: "EUR",
  euros: "EUR",
};

const NUM = String.raw`\d+(?:,\d{3})*(?:\.\d+)?(?:\s?[kKmM]\b)?`;
// £12.40 · $1,234 · € 5k · GBP 12.40 · USD12 · 12.40 GBP · 12 pounds
const FIGURE_RE = new RegExp(
  String.raw`(?:([£$€])\s?(${NUM}))|(?:\b(GBP|USD|EUR)\s?(${NUM}))|(?:(${NUM})\s?(GBP|USD|EUR|pounds?|dollars?|euros?)\b)`,
  "gi"
);

export function parseAmount(raw: string): { value: number; hasDecimals: boolean } {
  const t = raw.replace(/,/g, "").trim();
  const m = /^(\d+(?:\.\d+)?)\s?([kKmM])?$/.exec(t);
  if (!m) return { value: Number.NaN, hasDecimals: false };
  const mult = m[2] ? (m[2].toLowerCase() === "k" ? 1_000 : 1_000_000) : 1;
  return { value: Number(m[1]) * mult, hasDecimals: m[1].includes(".") && !m[2] };
}

export function allowedFigures(e: CostEconomics): number[] {
  return [e.currentMonthlyCost, e.estimatedMonthlySaving, e.estimatedAnnualSaving]
    .filter((n) => Number.isFinite(n))
    .map((n) => Math.round(n * 100) / 100);
}

/** Exact to the penny, or a whole-number rendering (floor/round) of an allowed value. */
export function figureMatches(value: number, hasDecimals: boolean, allowed: number[]): boolean {
  return allowed.some((a) => {
    if (Math.abs(value - a) < 0.005) return true;
    if (!hasDecimals && (value === Math.round(a) || value === Math.floor(a))) return true;
    return false;
  });
}

function checkText(
  field: string,
  text: string,
  currency: string,
  allowed: number[],
  matched: string[],
  removed: RemovedFigure[]
): string {
  return text.replace(FIGURE_RE, (full, sym, n1, code1, n2, n3, code2) => {
    const unit = sym ? SYMBOL_TO_CODE[sym] : code1 ? code1.toUpperCase() : WORD_TO_CODE[String(code2).toLowerCase()];
    const { value, hasDecimals } = parseAmount(n1 ?? n2 ?? n3 ?? "");
    if (unit !== currency) {
      removed.push({ field, text: full, reason: "currency-mismatch" });
      return REMOVED_FIGURE;
    }
    if (!Number.isFinite(value) || !figureMatches(value, hasDecimals, allowed)) {
      removed.push({ field, text: full, reason: "unknown-value" });
      return REMOVED_FIGURE;
    }
    matched.push(full);
    return full;
  });
}

export function checkExplanationFigures(
  explanation: Explanation,
  economics: CostEconomics
): { explanation: Explanation; figureCheck: FigureCheck } {
  const currency = economics.currency;
  const allowed = allowedFigures(economics);
  const matched: string[] = [];
  const removed: RemovedFigure[] = [];
  const c = (field: string, t: string) => checkText(field, t, currency, allowed, matched, removed);
  const out: Explanation = {
    summary: c("summary", explanation.summary),
    whyWaste: c("whyWaste", explanation.whyWaste),
    risks: explanation.risks.map((r, i) => c(`risks[${i}]`, r)),
    verificationSteps: explanation.verificationSteps.map((s, i) => c(`verificationSteps[${i}]`, s)),
    nextAction: c("nextAction", explanation.nextAction),
  };
  return {
    explanation: out,
    figureCheck: {
      status: removed.length ? "stripped" : "passed",
      matched,
      removed,
      allowed: { currency, values: allowed },
    },
  };
}
