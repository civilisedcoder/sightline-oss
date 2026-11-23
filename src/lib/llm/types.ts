/**
 * Provider-agnostic LLM types. The AI layer explains; deterministic code
 * calculates. Nothing here ever computes or changes savings figures.
 *
 * Client-safe: no Node / AWS imports (the settings UI imports these types).
 */

/** Built-in provider ids. `none` (default) disables the AI layer entirely. */
export const LLM_PROVIDER_IDS = ["none", "bedrock", "openai", "openrouter"] as const;
export type BuiltInLlmProviderId = (typeof LLM_PROVIDER_IDS)[number];
/** Registry ids are open so new providers (anthropic, azure-openai, ollama…) can be added. */
export type LlmProviderId = BuiltInLlmProviderId | (string & {});

export type LlmRole = "user" | "assistant";

export interface LlmMessage {
  role: LlmRole;
  content: string;
}

export interface LlmCompleteRequest {
  system?: string;
  messages: LlmMessage[];
  maxTokens?: number;
  temperature?: number;
  /** "json" asks the model for a single JSON object (native JSON mode where supported). */
  responseFormat?: "text" | "json";
  /** Optional caller abort signal (combined with the provider timeout). */
  signal?: AbortSignal;
}

export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface LlmCompleteResult {
  text: string;
  usage: LlmUsage;
  /** Model id reported by the provider (falls back to the configured model). */
  model: string;
  provider: LlmProviderId;
  finishReason?: string;
}

export interface LlmProvider {
  readonly id: LlmProviderId;
  readonly model: string;
  complete(request: LlmCompleteRequest): Promise<LlmCompleteResult>;
}

/** Resolved, server-side config. `apiKey` must never reach the client or logs. */
export interface LlmConfig {
  provider: LlmProviderId;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  /** Bedrock region (defaults to AWS_REGION / eu-west-1). */
  region?: string;
  /** OpenRouter attribution headers (optional). */
  httpReferer?: string;
  appTitle?: string;
  timeoutMs: number;
  maxRetries: number;
}

export type LlmConfigSource = "env" | "store" | "default";

/** Safe-to-return view of the config (key masked to last 4). */
export interface LlmConfigPublic {
  provider: LlmProviderId;
  enabled: boolean;
  model?: string;
  baseUrl?: string;
  region?: string;
  httpReferer?: string;
  appTitle?: string;
  apiKeySet: boolean;
  /** e.g. ****abcd, or **** for short keys; undefined when unset. */
  apiKeyMasked?: string;
  timeoutMs: number;
  maxRetries: number;
  sources: {
    provider: LlmConfigSource;
    model: LlmConfigSource;
    apiKey: LlmConfigSource;
    baseUrl: LlmConfigSource;
    region: LlmConfigSource;
  };
  /** Effective default model / base URL the provider will use when unset. */
  effectiveModel?: string;
  effectiveBaseUrl?: string;
}

export interface LlmProviderInfo {
  id: LlmProviderId;
  label: string;
  requiresApiKey: boolean;
  defaultModel?: string;
  defaultBaseUrl?: string;
  supportsBaseUrl: boolean;
  supportsRegion: boolean;
}
