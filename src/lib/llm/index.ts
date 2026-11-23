/** Sightline pluggable AI layer (server-side). Explains; never calculates. */
export * from "./types";
export * from "./errors";
export { withRetry, backoffDelay, parseRetryAfter } from "./retry";
export {
  registerLlmProvider,
  listLlmProviders,
  getLlmProviderInfo,
  isKnownLlmProvider,
  createLlmProvider,
  type LlmProviderFactory,
} from "./registry";
export {
  resolveLlmConfig,
  resolveLlmConfigSync,
  getPublicLlmConfig,
  toPublicLlmConfig,
  saveLlmSettings,
  mergeLlmSettings,
  loadStoredLlmSettings,
  resetLlmSettingsCache,
  maskApiKey,
  type StoredLlmSettings,
  type LlmSettingsInput,
} from "./config";
export { OpenAiCompatibleProvider, chatCompletionsUrl } from "./providers/openai-compatible";
export { createOpenAiProvider, OPENAI_DEFAULT_BASE_URL, OPENAI_DEFAULT_MODEL } from "./providers/openai";
export { createOpenRouterProvider, OPENROUTER_BASE_URL, OPENROUTER_DEFAULT_MODEL } from "./providers/openrouter";
export { createBedrockProvider, BedrockProvider, mapBedrockError } from "./providers/bedrock";
export { explainOpportunity, type ExplanationResult, type ExplainOptions } from "./explain/explainer";
export { buildExplainPayload, scrubText, EXPLAIN_SYSTEM_PROMPT } from "./explain/payload";
export { parseExplanation, type Explanation } from "./explain/schema";
export { checkExplanationFigures, REMOVED_FIGURE, type FigureCheck } from "./explain/figures";
export {
  rememberOpportunities,
  getRememberedOpportunity,
  isCostOpportunityLike,
} from "./explain/opportunity-registry";
export { defaultExplanationCache, createMemoryExplanationCache } from "./explain/cache";
