/**
 * AI vendor ids and labels shared by core (budgets, virtual tags, the cost
 * explorer's ai_source values) and the Enterprise AI vendor connectors in
 * ee/lib/llm-usage, which re-export them.
 */
export type PullProvider = "openai" | "anthropic" | "openrouter" | "litellm" | "cursor" | "fireworks" | "baseten" | "elevenlabs" | "cloudflare";
/** Push sources: they POST to an ingest endpoint with a hashed per-connection token. */
export type PushProvider = "otel" | "kong";
export type UsageProvider = PullProvider | PushProvider;
export const PUSH_PROVIDERS: readonly PushProvider[] = ["otel", "kong"];

export function isPushProvider(p: string): p is PushProvider {
  return (PUSH_PROVIDERS as readonly string[]).includes(p);
}

/** Pull sources only. OpenTelemetry connections are created separately; they push, they are not polled. */
export const USAGE_PROVIDERS: readonly PullProvider[] = ["openai", "anthropic", "openrouter", "litellm", "cursor", "fireworks", "baseten", "elevenlabs", "cloudflare"];

export const PROVIDER_LABELS: Record<UsageProvider, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  openrouter: "OpenRouter",
  litellm: "LiteLLM proxy",
  cursor: "Cursor",
  fireworks: "Fireworks AI",
  baseten: "Baseten",
  elevenlabs: "ElevenLabs",
  cloudflare: "Cloudflare AI Gateway",
  otel: "OpenTelemetry",
  kong: "Kong AI Gateway",
};

export function isPullProvider(p: string): p is PullProvider {
  return (USAGE_PROVIDERS as readonly string[]).includes(p);
}

/** Canonical model id for matching across vendors ("anthropic.claude-…-v1:0" → "claude-…"). */
export function normaliseModel(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/^.*\//, "")
    .replace(/^(us|eu|apac|global|jp|au|us-gov)\./, "")
    .replace(/^(anthropic|amazon|meta|mistral|cohere|ai21|openai)\./, "")
    .replace(/-v\d+(:\d+)?$/, "")
    .replace(/[-@](\d{4}-\d{2}-\d{2}|\d{8})$/, "")
    .replace(/-latest$/, "")
    .replace(/\./g, "-");
}
