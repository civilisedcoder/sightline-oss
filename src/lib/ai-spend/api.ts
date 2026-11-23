/**
 * Request validation + response shaping for /api/ai-spend (pure, testable).
 */
import { forecastSpend, runScenario, type ScenarioRequest, type ScenarioResult } from "./scenarios";
import { PLANNED_AI_SPEND_SOURCES } from "./registry";
import type { AiSpendForecast, AiSpendResult } from "./types";

export function aiSpendView(ai: AiSpendResult | undefined, meta: { scannedAt?: string; runId?: string; mode?: string }) {
  if (!ai) return { aiSpend: null, plannedSources: PLANNED_AI_SPEND_SOURCES, ...meta };
  // Records can be large; the page only needs the summary, usage and opportunities.
  const { records, ...rest } = ai;
  return { aiSpend: { ...rest, recordCount: records.length }, plannedSources: PLANNED_AI_SPEND_SOURCES, ...meta };
}

const KINDS = new Set(["model-swap", "routing", "prompt-caching", "batch", "forecast"]);
const str = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 200 ? v : undefined);
const num = (v: unknown, lo: number, hi: number) =>
  typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined;

export type ScenarioBody =
  | { ok: true; req: ScenarioRequest }
  | { ok: true; forecast: { monthlyGrowthRate: number; basisDays?: number } }
  | { ok: false; error: string };

export function parseScenarioBody(body: unknown): ScenarioBody {
  const b = (body ?? {}) as Record<string, unknown>;
  const kind = str(b.kind);
  if (!kind || !KINDS.has(kind)) return { ok: false, error: "kind must be model-swap, routing, prompt-caching, batch or forecast" };
  if (kind === "forecast") {
    const g = b.monthlyGrowthRate === undefined ? 0 : num(b.monthlyGrowthRate, -0.9, 5);
    if (g === undefined) return { ok: false, error: "monthlyGrowthRate must be between -0.9 and 5" };
    const basis = b.basisDays === undefined ? undefined : num(b.basisDays, 2, 90);
    if (b.basisDays !== undefined && basis === undefined) return { ok: false, error: "basisDays must be 2-90" };
    return { ok: true, forecast: { monthlyGrowthRate: g, ...(basis ? { basisDays: basis } : {}) } };
  }
  const model = str(b.model);
  const region = str(b.region);
  if (!model || !region) return { ok: false, error: "model and region are required" };
  switch (kind) {
    case "model-swap": {
      const toModel = str(b.toModel);
      return toModel ? { ok: true, req: { kind, model, region, toModel } } : { ok: false, error: "toModel is required" };
    }
    case "routing": {
      const toModel = str(b.toModel);
      const share = num(b.share, 0, 1);
      if (!toModel || share === undefined) return { ok: false, error: "toModel and share (0-1) are required" };
      return { ok: true, req: { kind, model, region, toModel, share } };
    }
    case "prompt-caching": {
      const h = num(b.cacheHitRatio, 0, 1);
      const w = b.cacheWriteRatio === undefined ? 0 : num(b.cacheWriteRatio, 0, 1);
      if (h === undefined || w === undefined || h + w > 1) return { ok: false, error: "cacheHitRatio (0-1) required; cacheHitRatio + cacheWriteRatio must be <= 1" };
      return { ok: true, req: { kind, model, region, cacheHitRatio: h, cacheWriteRatio: w } };
    }
    default: {
      const s = num(b.eligibleShare, 0, 1);
      if (s === undefined) return { ok: false, error: "eligibleShare (0-1) is required" };
      return { ok: true, req: { kind: "batch", model, region, eligibleShare: s } };
    }
  }
}

export function evaluateScenario(
  ai: AiSpendResult,
  parsed: Exclude<ScenarioBody, { ok: false }>
): { scenario?: ScenarioResult; forecast?: AiSpendForecast | null } {
  if ("forecast" in parsed) {
    return {
      forecast:
        forecastSpend(ai.summary.daily, {
          basisDays: parsed.forecast.basisDays ?? ai.summary.window.days,
          monthlyGrowthRate: parsed.forecast.monthlyGrowthRate,
        }) ?? null,
    };
  }
  return { scenario: runScenario(parsed.req, ai.usage) };
}
