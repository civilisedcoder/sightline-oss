/**
 * Pure "realised" overlay helpers (no server imports, safe in client code).
 * See ./realised.ts for the server-side reader.
 */
import type { CostOpportunity, CostSummary, RealisedSummary } from "@/lib/scan-engine/cost-opportunity";
import type { ScanResult } from "@/lib/scan-engine/types";
/** Where a realised saving was measured (same values as the IaC change verification source). */
type VerificationSource = "cost-explorer" | "cur" | "fixture";

export type RealisedDoc = Record<string, NonNullable<CostOpportunity["verification"]> & { status: "realised"; changeId: string; source: VerificationSource }>;


/** Opportunities with a verified saving get status "realised" and their verification. */
export function applyRealised<T extends CostOpportunity>(opps: T[], doc: RealisedDoc): T[] {
  return opps.map((o) => {
    const v = doc[o.id];
    if (!v) return o;
    const { implementedAt, predictedMonthlySaving, realisedMonthlySaving } = v;
    return { ...o, status: "realised", verification: { implementedAt, predictedMonthlySaving, realisedMonthlySaving } };
  });
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Totals over realised opportunities (predicted falls back to the estimate). */
export function realisedTotals(opps: CostOpportunity[]): RealisedSummary {
  const done = opps.filter((o) => o.status === "realised");
  return {
    count: done.length,
    predictedMonthlySaving: r2(done.reduce((s, o) => s + (o.verification?.predictedMonthlySaving ?? o.economics.estimatedMonthlySaving), 0)),
    realisedMonthlySaving: r2(done.reduce((s, o) => s + (o.verification?.realisedMonthlySaving ?? 0), 0)),
  };
}

/**
 * Overlay a scan result. Realised items leave the "potential" totals (the
 * saving is already banked) and are summed into costSummary.realised.
 */
export function withRealised(result: ScanResult, doc: RealisedDoc): ScanResult {
  if (!result.opportunities?.length || !Object.keys(doc).length) return result;
  const opportunities = applyRealised(result.opportunities, doc);
  const newly = opportunities.filter((o, i) => o.status === "realised" && result.opportunities[i]!.status === "open");
  const totals = realisedTotals(opportunities);
  if (!totals.count) return result;
  let costSummary: CostSummary | undefined = result.costSummary;
  if (costSummary) {
    const less = newly.filter((o) => !o.economics.savingUnknown).reduce((s, o) => s + o.economics.estimatedMonthlySaving, 0);
    const lessHigh = newly.filter((o) => !o.economics.savingUnknown && o.analysis.confidence >= 0.75).reduce((s, o) => s + o.economics.estimatedMonthlySaving, 0);
    costSummary = {
      ...costSummary,
      potentialMonthlySaving: r2(Math.max(0, costSummary.potentialMonthlySaving - less)),
      highConfidenceMonthlySaving: r2(Math.max(0, costSummary.highConfidenceMonthlySaving - lessHigh)),
      realised: totals,
    };
  }
  return { ...result, opportunities, costSummary };
}


/** Demo only: mark the top known-saving opportunity as realised (96% of its estimate). */
export function demoRealisedDoc(result: ScanResult): RealisedDoc {
  const o = [...(result.opportunities ?? [])].filter((x) => x.status === "open" && !x.economics.savingUnknown && x.economics.estimatedMonthlySaving > 0).sort((a, b) => b.economics.estimatedMonthlySaving - a.economics.estimatedMonthlySaving || a.id.localeCompare(b.id))[0];
  if (!o) return {};
  const p = o.economics.estimatedMonthlySaving;
  return { [o.id]: { status: "realised", changeId: "demo-change-2", source: "fixture", implementedAt: "2026-10-20T16:05:00.000Z", predictedMonthlySaving: p, realisedMonthlySaving: Math.round(p * 96) / 100 } };
}
