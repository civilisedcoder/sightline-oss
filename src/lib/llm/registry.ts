/**
 * Provider registry / factory. Built-ins: none, bedrock, openai, openrouter.
 * Add a provider (Anthropic direct, Azure OpenAI, Ollama…) with
 * `registerLlmProvider(info, factory)` — the explainer only sees LlmProvider.
 */

import { LlmConfigError } from "./errors";
import { bedrockInfo, createBedrockProvider } from "./providers/bedrock";
import { createOpenAiProvider, openaiInfo } from "./providers/openai";
import { createOpenRouterProvider, openrouterInfo } from "./providers/openrouter";
import type { LlmConfig, LlmProvider, LlmProviderId, LlmProviderInfo } from "./types";

export type LlmProviderFactory = (config: LlmConfig) => LlmProvider;

const noneInfo: LlmProviderInfo = {
  id: "none",
  label: "None (AI layer off)",
  requiresApiKey: false,
  supportsBaseUrl: false,
  supportsRegion: false,
};

interface Entry {
  info: LlmProviderInfo;
  factory?: LlmProviderFactory;
}

const registry = new Map<string, Entry>([
  ["none", { info: noneInfo }],
  ["bedrock", { info: bedrockInfo, factory: (c) => createBedrockProvider(c) }],
  ["openai", { info: openaiInfo, factory: (c) => createOpenAiProvider(c) }],
  ["openrouter", { info: openrouterInfo, factory: (c) => createOpenRouterProvider(c) }],
]);

export function registerLlmProvider(info: LlmProviderInfo, factory: LlmProviderFactory): void {
  if (info.id === "none") throw new LlmConfigError('"none" is reserved');
  registry.set(info.id, { info, factory });
}

export function isKnownLlmProvider(id: string): boolean {
  return registry.has(id);
}

export function listLlmProviders(): LlmProviderInfo[] {
  return [...registry.values()].map((e) => e.info);
}

export function getLlmProviderInfo(id: LlmProviderId): LlmProviderInfo | undefined {
  return registry.get(id)?.info;
}

/** Returns null when the provider is `none` (AI layer disabled). */
export function createLlmProvider(config: LlmConfig): LlmProvider | null {
  if (!config.provider || config.provider === "none") return null;
  const entry = registry.get(config.provider);
  if (!entry?.factory) {
    throw new LlmConfigError(`Unknown LLM provider "${config.provider}"`);
  }
  return entry.factory(config);
}
