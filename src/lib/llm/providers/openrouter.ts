import { LlmConfigError } from "../errors";
import type { RetryOptions } from "../retry";
import type { LlmConfig, LlmProviderInfo } from "../types";
import { OpenAiCompatibleProvider, type FetchLike } from "./openai-compatible";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const OPENROUTER_DEFAULT_MODEL = "openai/gpt-4o-mini";

export const openrouterInfo: LlmProviderInfo = {
  id: "openrouter",
  label: "OpenRouter",
  requiresApiKey: true,
  defaultModel: OPENROUTER_DEFAULT_MODEL,
  defaultBaseUrl: OPENROUTER_BASE_URL,
  supportsBaseUrl: true,
  supportsRegion: false,
};

export function createOpenRouterProvider(
  config: LlmConfig,
  deps: { fetch?: FetchLike; retry?: Omit<RetryOptions, "maxRetries"> } = {}
): OpenAiCompatibleProvider {
  if (!config.apiKey) {
    throw new LlmConfigError("openrouter provider needs SIGHTLINE_LLM_API_KEY (or a key saved at /settings).");
  }
  // Optional attribution headers (https://openrouter.ai/docs/api-reference/overview).
  const extraHeaders: Record<string, string> = {};
  if (config.httpReferer) extraHeaders["HTTP-Referer"] = config.httpReferer;
  if (config.appTitle) extraHeaders["X-Title"] = config.appTitle;
  return new OpenAiCompatibleProvider({
    id: "openrouter",
    baseUrl: config.baseUrl || OPENROUTER_BASE_URL,
    model: config.model || OPENROUTER_DEFAULT_MODEL,
    apiKey: config.apiKey,
    extraHeaders,
    timeoutMs: config.timeoutMs,
    maxRetries: config.maxRetries,
    nativeJsonMode: true,
    fetch: deps.fetch,
    retry: deps.retry,
  });
}
