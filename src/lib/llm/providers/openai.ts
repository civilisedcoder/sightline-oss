import { LlmConfigError } from "../errors";
import type { RetryOptions } from "../retry";
import type { LlmConfig, LlmProviderInfo } from "../types";
import { OpenAiCompatibleProvider, type FetchLike } from "./openai-compatible";

export const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";
export const OPENAI_DEFAULT_MODEL = "gpt-4o-mini";

export const openaiInfo: LlmProviderInfo = {
  id: "openai",
  label: "OpenAI (or any OpenAI-compatible base URL)",
  requiresApiKey: true,
  defaultModel: OPENAI_DEFAULT_MODEL,
  defaultBaseUrl: OPENAI_DEFAULT_BASE_URL,
  supportsBaseUrl: true,
  supportsRegion: false,
};

/** True for local OpenAI-compatible servers (e.g. Ollama) that need no key. */
export function isLocalBaseUrl(baseUrl?: string): boolean {
  if (!baseUrl) return false;
  try {
    const h = new URL(baseUrl).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

export function createOpenAiProvider(
  config: LlmConfig,
  deps: { fetch?: FetchLike; retry?: Omit<RetryOptions, "maxRetries"> } = {}
): OpenAiCompatibleProvider {
  const baseUrl = config.baseUrl || OPENAI_DEFAULT_BASE_URL;
  if (!config.apiKey && !isLocalBaseUrl(baseUrl)) {
    throw new LlmConfigError("openai provider needs SIGHTLINE_LLM_API_KEY (or a key saved at /settings).");
  }
  return new OpenAiCompatibleProvider({
    id: "openai",
    baseUrl,
    model: config.model || OPENAI_DEFAULT_MODEL,
    apiKey: config.apiKey,
    timeoutMs: config.timeoutMs,
    maxRetries: config.maxRetries,
    // Custom endpoints may not implement response_format; the prompt still asks for JSON.
    nativeJsonMode: baseUrl === OPENAI_DEFAULT_BASE_URL,
    fetch: deps.fetch,
    retry: deps.retry,
  });
}
