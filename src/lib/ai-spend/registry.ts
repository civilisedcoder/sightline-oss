/**
 * AI spend source registry. Bedrock is the only implemented source; the rest
 * are planned and listed so the UI / docs can show what is coming.
 */
import { createBedrockSource } from "./sources/bedrock";
import type { AiSpendSource } from "./types";

export const PLANNED_AI_SPEND_SOURCES = [
  { id: "openai", provider: "OpenAI", via: "Usage & Costs API (admin key, read-only)" },
  { id: "anthropic", provider: "Anthropic", via: "Usage & Cost Admin API (read-only)" },
  { id: "openrouter", provider: "OpenRouter", via: "Activity / generation stats API" },
  { id: "litellm", provider: "LiteLLM", via: "Spend logs (proxy DB / API)" },
] as const;

const sources = new Map<string, () => AiSpendSource>([["bedrock", () => createBedrockSource()]]);

export function registerAiSpendSource(id: string, factory: () => AiSpendSource): void {
  sources.set(id, factory);
}

export function enabledAiSpendSources(env: NodeJS.ProcessEnv = process.env): AiSpendSource[] {
  const raw = (env.SIGHTLINE_AI_SOURCES ?? "bedrock").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (raw.includes("off") || raw.includes("none")) return [];
  return raw.flatMap((id) => {
    const f = sources.get(id);
    return f ? [f()] : [];
  });
}
