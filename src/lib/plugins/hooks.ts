/**
 * Core call sites for Enterprise behaviour. Each hook delegates to the ee
 * plugin when this build includes it and otherwise does the core-only thing
 * (no AI vendor spend, no IaC overlay, ...). Licence checks stay where they
 * were (proxy, MCP, scheduler, routes).
 */
import type { AiCostLoad, AiCostSource } from "@/lib/cost-data/ai-source";
import type { PlatformStore } from "@/lib/platform/store";
import type { ScanResult } from "@/lib/scan-engine/types";
import { loadEe } from "./ee";

export const emptyAiCostLoad = (): AiCostLoad => ({ lines: [], connected: false, bedrockExcluded: 0, overlapRemoved: 0, sources: [] });

/** AI vendor spend for the cost explorer: the ee source, or an empty "not connected" load. */
export function aiCostSource(opts: { demo?: boolean } = {}): AiCostSource {
  let src: AiCostSource | undefined;
  return {
    async load(start, end) {
      const ee = await loadEe();
      if (!ee) return emptyAiCostLoad();
      src ??= ee.aiCostSource(opts);
      return src.load(start, end);
    },
  };
}

/** Realised IaC savings on a scan result (unchanged without ee). */
export async function overlayScan<T extends ScanResult | undefined | null>(result: T, store?: PlatformStore): Promise<T> {
  const ee = await loadEe();
  return ee ? ee.overlayScan(result, store) : result;
}
