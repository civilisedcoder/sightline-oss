/**
 * Contract for AI vendor spend in the cost explorer. Core defines it; the
 * Enterprise AI vendor connectors (ee/lib/llm-usage) implement it and register
 * through the ee plugin. Without ee there is no AI vendor spend: the explorer
 * gets an empty, "not connected" load.
 */
import type { LineAttrs } from "@/lib/allocation/virtual-tags";

export interface AiCostLine {
  attrs: LineAttrs & { provider: string };
  /** De-duplicated cost (USD). AI vendors have no amortisation: billed and effective are the same. */
  billed: number;
  effective: number;
  currency: "USD";
}

export interface AiCostLoad {
  lines: AiCostLine[];
  /** False when no LLM usage source is connected at all. */
  connected: boolean;
  bedrockExcluded: number;
  overlapRemoved: number;
  sources: { name: string; provider: string; ok: boolean; error?: string }[];
}

export interface AiCostSource {
  load(start: string, end: string): Promise<AiCostLoad>;
}

