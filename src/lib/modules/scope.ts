import { summariseOpportunities } from "@/lib/scan-engine/cost-opportunity";
import type { ScanResult } from "@/lib/scan-engine/types";
import { opportunitiesForModule, type ModuleId } from "./registry";

/**
 * A ScanResult narrowed to one module's opportunities, with the cost summary
 * recomputed deterministically from them (monthly spend kept as billed).
 */
export function scopeResultToModule(result: ScanResult, id: ModuleId): ScanResult {
  const opportunities = opportunitiesForModule(id, result.opportunities);
  if (!result.costSummary) return { ...result, opportunities };
  const { currency, monthlySpend } = result.costSummary;
  return { ...result, opportunities, costSummary: { ...result.costSummary, ...summariseOpportunities(opportunities, currency, monthlySpend) } };
}
