/**
 * Explanation cache keyed by opportunity id + provider/model + payload
 * fingerprint (so changed economics/evidence never reuse a stale answer).
 * In memory, mirrored to `.data/llm-explanations.json` (explanation text only —
 * no prompts, no keys). SIGHTLINE_LLM_STORE=memory skips the file.
 */

import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import type { ExplanationResult } from "./explainer";

export const MAX_CACHED_EXPLANATIONS = 500;

type CacheState = { entries: Map<string, ExplanationResult>; loaded: boolean };
const globalKey = "__sightlineLlmExplanations" as const;
const g = globalThis as typeof globalThis & { [globalKey]?: CacheState };
const state: CacheState = (g[globalKey] ??= { entries: new Map(), loaded: false });

function filePath(): string {
  return path.join(process.cwd(), ".data", "llm-explanations.json");
}

function fileEnabled(): boolean {
  return (process.env.SIGHTLINE_LLM_STORE ?? "file").toLowerCase() !== "memory";
}

export function explanationCacheKey(opportunityId: string, provider: string, model: string, fingerprint: string): string {
  return `${opportunityId}::${provider}:${model}::${fingerprint}`;
}

async function loadOnce(): Promise<void> {
  if (state.loaded) return;
  state.loaded = true;
  if (!fileEnabled()) return;
  try {
    const parsed = JSON.parse(await readFile(filePath(), "utf8")) as { entries?: [string, ExplanationResult][] };
    for (const [k, v] of parsed.entries ?? []) if (!state.entries.has(k)) state.entries.set(k, v);
  } catch {
    // Missing / unreadable: start empty.
  }
}

export interface ExplanationCache {
  get(key: string): Promise<ExplanationResult | undefined>;
  set(key: string, value: ExplanationResult): Promise<void>;
}

export const defaultExplanationCache: ExplanationCache = {
  async get(key) {
    await loadOnce();
    return state.entries.get(key);
  },
  async set(key, value) {
    await loadOnce();
    state.entries.delete(key);
    state.entries.set(key, value);
    while (state.entries.size > MAX_CACHED_EXPLANATIONS) {
      const oldest = state.entries.keys().next().value;
      if (oldest === undefined) break;
      state.entries.delete(oldest);
    }
    if (!fileEnabled()) return;
    try {
      await mkdir(path.dirname(filePath()), { recursive: true });
      await writeFile(filePath(), JSON.stringify({ entries: [...state.entries.entries()] }), {
        encoding: "utf8",
        mode: 0o600,
      });
    } catch {
      // Best effort; the in-memory copy is still served.
    }
  },
};

/** Simple in-memory cache (tests). */
export function createMemoryExplanationCache(): ExplanationCache & { size(): number } {
  const m = new Map<string, ExplanationResult>();
  return {
    async get(k) {
      return m.get(k);
    },
    async set(k, v) {
      m.set(k, v);
    },
    size: () => m.size,
  };
}
