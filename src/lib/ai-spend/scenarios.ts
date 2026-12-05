/**
 * Deterministic what-if scenarios and forecast. Pure functions: same input,
 * same output; no AWS or LLM calls. All prices come from the list-price table.
 */
import { round2 } from "@/lib/scan-engine/cost-opportunity";
import { bedrockPrices, lookupPrice, type ModelPrice, type PriceTable } from "./pricing";
import type { AiForecastPoint, AiSpendForecast, ModelUsage } from "./types";

export type ScenarioKind = "model-swap" | "routing" | "prompt-caching" | "batch";

export interface ScenarioResult {
  kind: ScenarioKind;
  ok: boolean;
  /** Why the scenario could not be computed (e.g. a model has no verified price). */
  reason?: string;
  currentMonthly: number;
  scenarioMonthly: number;
  /** current − scenario (positive = saving). */
  monthlyDelta: number;
  annualDelta: number;
  savingPercent: number;
  currency: "USD";
  priceBasis: "list-prices";
  assumptions: string[];
  confidence: number;
  risk: "very-low" | "low" | "medium" | "high";
  riskNote?: string;
}

const M = 1e6;

function cost(p: ModelPrice, input: number, output: number): number {
  return (input / M) * p.inputPer1M + (output / M) * p.outputPer1M;
}

function result(
  kind: ScenarioKind,
  current: number,
  scenario: number,
  assumptions: string[],
  confidence: number,
  risk: ScenarioResult["risk"],
  riskNote?: string
): ScenarioResult {
  const delta = current - scenario;
  return {
    kind,
    ok: true,
    currentMonthly: round2(current),
    scenarioMonthly: round2(scenario),
    monthlyDelta: round2(delta),
    annualDelta: round2(delta * 12),
    savingPercent: current > 0 ? Math.round((delta / current) * 1000) / 10 : 0,
    currency: "USD",
    priceBasis: "list-prices",
    assumptions,
    confidence,
    risk,
    ...(riskNote ? { riskNote } : {}),
  };
}

function fail(kind: ScenarioKind, reason: string): ScenarioResult {
  return {
    kind,
    ok: false,
    reason,
    currentMonthly: 0,
    scenarioMonthly: 0,
    monthlyDelta: 0,
    annualDelta: 0,
    savingPercent: 0,
    currency: "USD",
    priceBasis: "list-prices",
    assumptions: [],
    confidence: 0,
    risk: "low",
  };
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));

function prices(usage: ModelUsage, to: string | undefined, t: PriceTable) {
  const from = lookupPrice(usage.model, usage.region, t);
  const target = to ? lookupPrice(to, usage.region, t) : undefined;
  return { from, target };
}

/** Move all traffic from usage.model to `toModel` with the same token volumes. */
export function modelSwapScenario(usage: ModelUsage, toModel: string, t: PriceTable = bedrockPrices()): ScenarioResult {
  const { from, target } = prices(usage, toModel, t);
  if (!from) return fail("model-swap", `No verified list price for ${usage.model} in ${usage.region}.`);
  if (!target) return fail("model-swap", `No verified list price for ${toModel} in ${usage.region}.`);
  const current = cost(from, usage.monthlyInputTokens, usage.monthlyOutputTokens);
  const next = cost(target, usage.monthlyInputTokens, usage.monthlyOutputTokens);
  const sameFamily = from.family === target.family;
  return result(
    "model-swap",
    current,
    next,
    [
      `Same monthly token volumes (${fmt(usage.monthlyInputTokens)} input, ${fmt(usage.monthlyOutputTokens)} output) on ${target.model}.`,
      `List prices (USD per 1M tokens): ${from.model} ${from.inputPer1M}/${from.outputPer1M}; ${target.model} ${target.inputPer1M}/${target.outputPer1M} (effective ${target.effectiveDate}).`,
      "Different models tokenise differently and may answer at different lengths; validate with an evaluation set.",
    ],
    sameFamily ? 0.5 : 0.35,
    sameFamily ? "medium" : "high",
    "Quality risk: a smaller or different model can lower answer quality. Run an A/B evaluation before switching."
  );
}

/** Route `share` (0..1) of requests to a cheaper model; the rest stays. */
export function routingScenario(usage: ModelUsage, toModel: string, share: number, t: PriceTable = bedrockPrices()): ScenarioResult {
  const s = clamp01(share);
  const { from, target } = prices(usage, toModel, t);
  if (!from) return fail("routing", `No verified list price for ${usage.model} in ${usage.region}.`);
  if (!target) return fail("routing", `No verified list price for ${toModel} in ${usage.region}.`);
  const current = cost(from, usage.monthlyInputTokens, usage.monthlyOutputTokens);
  const next =
    cost(from, usage.monthlyInputTokens * (1 - s), usage.monthlyOutputTokens * (1 - s)) +
    cost(target, usage.monthlyInputTokens * s, usage.monthlyOutputTokens * s);
  return result(
    "routing",
    current,
    next,
    [
      `${Math.round(s * 100)}% of requests routed to ${target.model}; routed requests have the average token mix.`,
      "Excludes any router fee (Bedrock Intelligent Prompt Routing is billed per request).",
    ],
    0.5,
    s > 0.5 ? "high" : "medium",
    "Quality risk for the routed share; route only simple or low-stakes requests."
  );
}

/** A share of input tokens is served from the prompt cache at the cached-read price. */
export function promptCachingScenario(
  usage: ModelUsage,
  cacheHitRatio: number,
  opts: { cacheWriteRatio?: number } = {},
  t: PriceTable = bedrockPrices()
): ScenarioResult {
  const h = clamp01(cacheHitRatio);
  const w = clamp01(opts.cacheWriteRatio ?? 0);
  const p = lookupPrice(usage.model, usage.region, t);
  if (!p) return fail("prompt-caching", `No verified list price for ${usage.model} in ${usage.region}.`);
  if (p.cacheReadPer1M === undefined) {
    return fail("prompt-caching", `No published cached-input price for ${p.model} in the price table.`);
  }
  const current = cost(p, usage.monthlyInputTokens, usage.monthlyOutputTokens);
  const inT = usage.monthlyInputTokens;
  const next =
    ((inT * (1 - h - w)) / M) * p.inputPer1M +
    ((inT * h) / M) * p.cacheReadPer1M +
    ((inT * w) / M) * (p.cacheWritePer1M ?? p.inputPer1M) +
    (usage.monthlyOutputTokens / M) * p.outputPer1M;
  return result(
    "prompt-caching",
    current,
    next,
    [
      `${Math.round(h * 100)}% of input tokens read from cache at ${p.cacheReadPer1M}/1M (vs ${p.inputPer1M}/1M).`,
      `${Math.round(w * 100)}% of input tokens written to cache at ${p.cacheWritePer1M ?? p.inputPer1M}/1M.`,
      "Only stable prompt prefixes (system prompts, documents) are cacheable.",
    ],
    0.55,
    "low"
  );
}

/** A share of traffic moves to batch inference at the documented discount. */
export function batchScenario(usage: ModelUsage, eligibleShare: number, t: PriceTable = bedrockPrices()): ScenarioResult {
  const s = clamp01(eligibleShare);
  const p = lookupPrice(usage.model, usage.region, t);
  if (!p) return fail("batch", `No verified list price for ${usage.model} in ${usage.region}.`);
  if (p.batchDiscount === undefined) return fail("batch", `No documented batch discount for ${p.model}.`);
  const current = cost(p, usage.monthlyInputTokens, usage.monthlyOutputTokens);
  const next = current * (1 - s * p.batchDiscount);
  return result(
    "batch",
    current,
    next,
    [
      `${Math.round(s * 100)}% of traffic is latency-tolerant and moves to batch inference.`,
      `Batch discount ${Math.round(p.batchDiscount * 100)}% as documented on the Bedrock pricing page.`,
    ],
    0.6,
    "low",
    "Batch jobs complete asynchronously (hours), so only offline workloads qualify."
  );
}

export type ScenarioRequest =
  | { kind: "model-swap"; model: string; region: string; toModel: string }
  | { kind: "routing"; model: string; region: string; toModel: string; share: number }
  | { kind: "prompt-caching"; model: string; region: string; cacheHitRatio: number; cacheWriteRatio?: number }
  | { kind: "batch"; model: string; region: string; eligibleShare: number };

export function runScenario(req: ScenarioRequest, usage: ModelUsage[], t: PriceTable = bedrockPrices()): ScenarioResult {
  const u = mergeUsage(usage.filter((x) => x.model === req.model && x.region === req.region), req.model, req.region);
  if (!u) return fail(req.kind, `No usage recorded for ${req.model} in ${req.region}.`);
  switch (req.kind) {
    case "model-swap":
      return modelSwapScenario(u, req.toModel, t);
    case "routing":
      return routingScenario(u, req.toModel, req.share, t);
    case "prompt-caching":
      return promptCachingScenario(u, req.cacheHitRatio, { cacheWriteRatio: req.cacheWriteRatio }, t);
    case "batch":
      return batchScenario(u, req.eligibleShare, t);
  }
}

function mergeUsage(rows: ModelUsage[], model: string, region: string): ModelUsage | undefined {
  if (!rows.length) return undefined;
  return rows.reduce<ModelUsage>(
    (a, r) => ({
      ...a,
      monthlyInputTokens: a.monthlyInputTokens + r.monthlyInputTokens,
      monthlyOutputTokens: a.monthlyOutputTokens + r.monthlyOutputTokens,
      monthlyInvocations: a.monthlyInvocations + r.monthlyInvocations,
    }),
    { model, region, monthlyInputTokens: 0, monthlyOutputTokens: 0, monthlyInvocations: 0 }
  );
}

/**
 * Linear trend over the last `basisDays` of daily spend (least squares), then
 * an optional compounding monthly growth rate on top. Labelled a projection.
 */
export function forecastSpend(
  daily: AiForecastPoint[],
  opts: { basisDays?: number; monthlyGrowthRate?: number; horizonDays?: number } = {}
): AiSpendForecast | undefined {
  const basisDays = Math.max(2, Math.floor(opts.basisDays ?? 30));
  const horizon = Math.max(1, Math.floor(opts.horizonDays ?? 90));
  const g = Number.isFinite(opts.monthlyGrowthRate) ? (opts.monthlyGrowthRate as number) : 0;
  const pts = [...daily].sort((a, b) => a.date.localeCompare(b.date)).slice(-basisDays);
  if (pts.length < 2) return undefined;
  const n = pts.length;
  const xs = pts.map((_, i) => i);
  const ys = pts.map((p) => p.value);
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) ** 2;
  }
  const slope = den === 0 ? 0 : num / den;
  const intercept = my - slope * mx;
  const last = Date.parse(`${pts[n - 1].date}T00:00:00Z`);
  const points: AiForecastPoint[] = [];
  for (let d = 1; d <= horizon; d++) {
    const trend = Math.max(0, intercept + slope * (n - 1 + d));
    const growth = Math.pow(1 + g, d / 30);
    points.push({ date: new Date(last + d * 86400000).toISOString().slice(0, 10), value: round2(trend * growth) });
  }
  const sum = (k: number) => round2(points.slice(0, k).reduce((a, p) => a + p.value, 0));
  const next30 = sum(30);
  return {
    kind: "projection",
    method: "linear-trend",
    basisDays: n,
    slopePerDay: Math.round(slope * 10000) / 10000,
    monthlyGrowthRate: g,
    next30Days: next30,
    next90Days: sum(90),
    annualised: round2(next30 * 12),
    points,
    note: `Projection, not a commitment: least-squares line over the last ${n} days of billed spend${
      g ? `, plus ${Math.round(g * 100)}% compounding monthly growth` : ""
    }.`,
  };
}

function fmt(n: number): string {
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : String(Math.round(n));
}
