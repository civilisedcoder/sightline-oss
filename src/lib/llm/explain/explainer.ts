/**
 * Explain one CostOpportunity with the configured LLM. Deterministic code
 * owns every number: the prompt carries the computed economics, the output is
 * schema-validated, and any currency figure not equal to a deterministic value
 * is stripped and flagged. Prompts, outputs and keys are never logged.
 */

import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import { LlmDisabledError } from "../errors";
import type { LlmProvider, LlmUsage } from "../types";
import { defaultExplanationCache, explanationCacheKey, type ExplanationCache } from "./cache";
import { checkExplanationFigures, type FigureCheck } from "./figures";
import {
  EXPLAIN_SYSTEM_PROMPT,
  buildExplainPayload,
  buildExplainUserMessage,
  payloadFingerprint,
} from "./payload";
import { parseExplanation, type Explanation } from "./schema";

export interface ExplanationResult {
  opportunityId: string;
  explanation: Explanation;
  figureCheck: FigureCheck;
  /** The numbers to display — always the deterministic values, never the model's. */
  deterministic: {
    currency: string;
    currentMonthlyCost: number;
    estimatedMonthlySaving: number;
    estimatedAnnualSaving: number;
    savingPercent: number;
    confidence: number;
  };
  provider: string;
  model: string;
  usage: LlmUsage;
  generatedAt: string;
  cached: boolean;
  /** Fingerprint of the facts that were sent (for audit). */
  inputFingerprint: string;
}

export interface ExplainOptions {
  provider: LlmProvider | null;
  cache?: ExplanationCache;
  /** Bypass the cache and regenerate. */
  force?: boolean;
  maxTokens?: number;
}

export async function explainOpportunity(
  opportunity: CostOpportunity,
  opts: ExplainOptions
): Promise<ExplanationResult> {
  if (!opts.provider) throw new LlmDisabledError();
  const provider = opts.provider;
  const cache = opts.cache ?? defaultExplanationCache;

  const payload = buildExplainPayload(opportunity);
  const fingerprint = payloadFingerprint(payload);
  const key = explanationCacheKey(opportunity.id, provider.id, provider.model, fingerprint);

  if (!opts.force) {
    const hit = await cache.get(key);
    if (hit) return { ...hit, cached: true };
  }

  const completion = await provider.complete({
    system: EXPLAIN_SYSTEM_PROMPT,
    messages: [{ role: "user", content: buildExplainUserMessage(payload) }],
    maxTokens: opts.maxTokens ?? 800,
    temperature: 0.2,
    responseFormat: "json",
  });

  const parsed = parseExplanation(completion.text);
  const { explanation, figureCheck } = checkExplanationFigures(parsed, opportunity.economics);
  const e = opportunity.economics;
  const result: ExplanationResult = {
    opportunityId: opportunity.id,
    explanation,
    figureCheck,
    deterministic: {
      currency: e.currency,
      currentMonthlyCost: e.currentMonthlyCost,
      estimatedMonthlySaving: e.estimatedMonthlySaving,
      estimatedAnnualSaving: e.estimatedAnnualSaving,
      savingPercent: e.savingPercent,
      confidence: opportunity.analysis.confidence,
    },
    provider: provider.id,
    model: provider.model,
    usage: completion.usage,
    generatedAt: new Date().toISOString(),
    cached: false,
    inputFingerprint: fingerprint,
  };
  await cache.set(key, result);
  return result;
}
