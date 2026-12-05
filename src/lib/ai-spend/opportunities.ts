/**
 * Emit AI spend savings as CostOpportunity items so they rank by money with
 * every other opportunity. Only model swaps to a cheaper, same-family tier
 * where BOTH models have verified list prices.
 */
import { round2, type CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import { bedrockPrices, cheaperSameFamily, type PriceTable } from "./pricing";
import { modelSwapScenario } from "./scenarios";
import type { AiSpendRecord, ModelUsage } from "./types";

export const AI_SPEND_CHECK_ID = "ai-spend.bedrock-model-swap";
/** Ignore tiny savings (USD/month at list price). */
export const MIN_MONTHLY_SAVING = 5;

export function emitAiSpendOpportunities(
  usage: ModelUsage[],
  opts: { currency: string; lookbackDays: number; records?: AiSpendRecord[]; accountNames?: Map<string, string> },
  t: PriceTable = bedrockPrices()
): CostOpportunity[] {
  const out: CostOpportunity[] = [];
  for (const u of usage) {
    const candidates = cheaperSameFamily(u.model, u.region, t);
    const target = candidates[0]; // closest cheaper tier = least quality drop
    if (!target) continue;
    const s = modelSwapScenario(u, target.model, t);
    if (!s.ok || s.monthlyDelta <= 0) continue;
    // Money in the account's currency: apply the list-price saving % to the
    // billed model cost when CE lines matched; otherwise USD list estimate,
    // which is only valid when the account bills in USD.
    const pctSaving = s.currentMonthly > 0 ? s.monthlyDelta / s.currentMonthly : 0;
    let current: number;
    let basis: string;
    if (u.monthlyBilledCost !== undefined && u.monthlyBilledCost > 0) {
      current = u.monthlyBilledCost;
      basis = "billed Cost Explorer spend for this model × list-price saving %";
    } else if (opts.currency === "USD") {
      current = s.currentMonthly;
      basis = "CloudWatch token volumes × USD list prices (no matching billed line)";
    } else {
      continue;
    }
    const saving = round2(current * pctSaving);
    if (saving < MIN_MONTHLY_SAVING) continue;
    const accountId = u.accountId ?? "unknown";
    const evid = (opts.records ?? []).filter(
      (r) => r.model === u.model && r.region === u.region && (u.accountId === undefined || r.accountId === u.accountId)
    );
    const ceLines = evid.filter((r) => r.source === "bedrock-cost-explorer" && r.view === "usage");
    out.push({
      id: `ai-swap-${accountId}-${u.region}-${slug(u.model)}-to-${slug(target.model)}`,
      resource: {
        id: u.model,
        type: "bedrock:model",
        accountId,
        ...(opts.accountNames?.get(accountId) ? { accountName: opts.accountNames.get(accountId) } : {}),
        region: u.region,
        tags: {},
      },
      economics: {
        currentMonthlyCost: round2(current),
        estimatedMonthlySaving: saving,
        estimatedAnnualSaving: round2(saving * 12),
        savingPercent: Math.round(pctSaving * 1000) / 10,
        currency: opts.currency,
      },
      analysis: {
        category: "ai-spend",
        confidence: s.confidence,
        risk: s.risk,
        effort: "days",
        lookbackDays: opts.lookbackDays,
      },
      evidence: [
        {
          summary: `CloudWatch AWS/Bedrock: ${fmt(u.monthlyInputTokens)} input + ${fmt(u.monthlyOutputTokens)} output tokens and ${fmt(
            u.monthlyInvocations
          )} invocations per month on ${u.model} in ${u.region} (last ${opts.lookbackDays} days, normalised to 30).`,
        },
        {
          summary: `List prices (USD/1M tokens, effective ${target.effectiveDate}): ${u.model} → ${target.model} at ${target.inputPer1M}/${target.outputPer1M}; same token volumes cost ${s.savingPercent}% less.`,
          links: [target.source],
        },
        ...(ceLines.length
          ? [{ summary: `Cost Explorer: ${ceLines.length} billed Bedrock line(s) matched to ${u.model} (${[...new Set(ceLines.map((r) => r.usageType))].slice(0, 3).join(", ")}).` }]
          : []),
        { summary: `Saving basis: ${basis}.` },
      ],
      recommendation: {
        summary: `Evaluate ${target.model} instead of ${u.model} in ${u.region}`,
        reasoning:
          `${target.model} is a smaller tier of the same model family at a lower list price. ` +
          "Quality risk: a smaller model can answer worse; validate on an evaluation set (or route only simple requests) before switching.",
        implementation:
          "Run an offline evaluation on representative prompts, then switch the modelId (or an application inference profile) for a share of traffic and compare quality and spend. Sightline never changes models.",
      },
      checkId: AI_SPEND_CHECK_ID,
      status: "open",
    });
  }
  return out.sort((a, b) => b.economics.estimatedMonthlySaving - a.economics.estimatedMonthlySaving);
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function fmt(n: number): string {
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n));
}
