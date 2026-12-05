/**
 * Dedupe, reconcile and summarise AiSpendRecords (pure).
 */
import { round2 } from "@/lib/scan-engine/cost-opportunity";
import { bedrockPrices, estimateTokenCost, normaliseModelName, type PriceTable } from "./pricing";
import { forecastSpend } from "./scenarios";
import type {
  AiAttributionSummary,
  AiForecastPoint,
  AiSpendBucket,
  AiSpendRecord,
  AiSpendSummary,
  ModelUsage,
} from "./types";

export function dedupeKeyFor(r: Omit<AiSpendRecord, "dedupeKey">): string {
  const attr = r.attribution === "unattributed" ? "unattributed" : JSON.stringify(r.attribution);
  return [r.source, r.view, r.accountId, r.region, r.modelId ?? r.model, r.period, r.usageType ?? "", r.attributionDimension ?? "", attr].join("|");
}

/** Drop exact duplicates (same dedupe key); keeps the first occurrence. */
export function dedupeRecords(records: AiSpendRecord[]): AiSpendRecord[] {
  const seen = new Set<string>();
  const out: AiSpendRecord[] = [];
  for (const r of records) {
    if (seen.has(r.dedupeKey)) continue;
    seen.add(r.dedupeKey);
    out.push(r);
  }
  return out;
}

/**
 * Best-effort model name for a Bedrock CE usage type / service line, matched
 * against known model names (no guessing beyond a normalised substring match).
 */
export function modelFromUsageType(usageType: string, knownNames: string[]): string | undefined {
  const u = normaliseModelName(usageType);
  let best: string | undefined;
  for (const name of knownNames) {
    const n = normaliseModelName(name);
    if (n.length >= 4 && u.includes(n) && (!best || n.length > normaliseModelName(best).length)) best = name;
  }
  return best;
}

function bucketize(
  rows: AiSpendRecord[],
  keyOf: (r: AiSpendRecord) => string,
  total: number,
  costOf: (r: AiSpendRecord) => number = (r) => r.cost ?? 0
): AiSpendBucket[] {
  const m = new Map<string, AiSpendBucket>();
  for (const r of rows) {
    const k = keyOf(r);
    const b =
      m.get(k) ??
      ({ key: k, label: k, billedCost: 0, inputTokens: 0, outputTokens: 0, invocations: 0, share: 0 } as AiSpendBucket);
    b.billedCost += costOf(r);
    if (r.estimatedCost !== undefined) b.estimatedCost = (b.estimatedCost ?? 0) + r.estimatedCost;
    b.inputTokens += r.inputTokens ?? 0;
    b.outputTokens += r.outputTokens ?? 0;
    b.invocations += r.invocations ?? 0;
    m.set(k, b);
  }
  return [...m.values()]
    .map((b) => ({
      ...b,
      billedCost: round2(b.billedCost),
      ...(b.estimatedCost !== undefined ? { estimatedCost: round2(b.estimatedCost) } : {}),
      share: total > 0 ? Math.round((b.billedCost / total) * 1000) / 1000 : 0,
    }))
    .sort((a, b) => b.billedCost - a.billedCost || (b.estimatedCost ?? 0) - (a.estimatedCost ?? 0) || a.key.localeCompare(b.key));
}

export function attributionLabel(r: AiSpendRecord, dim: string): string {
  if (r.attribution === "unattributed") return "unattributed";
  const v = (r.attribution as Record<string, string | undefined>)[dim];
  return v ? v : "unattributed";
}

export interface SummariseInput {
  records: AiSpendRecord[];
  currency: string;
  window: { start: string; end: string; days: number };
  attributionTags: string[];
  growthRate?: number;
}

export function summariseAiSpend(input: SummariseInput): AiSpendSummary {
  const records = dedupeRecords(input.records);
  const billedUsage = records.filter((r) => r.view === "usage" && r.source !== "bedrock-cloudwatch");
  const metered = records.filter((r) => r.source === "bedrock-cloudwatch");
  const total = billedUsage.reduce((s, r) => s + (r.cost ?? 0), 0);

  // byModel: billed cost from CE lines + tokens / estimates from CloudWatch.
  const byModel = bucketize([...billedUsage, ...metered], (r) => r.model, total);
  const byRegion = bucketize([...billedUsage, ...metered], (r) => r.region, total);
  const accountRows = records.filter((r) => r.view === "account");
  const byAccount = bucketize(accountRows.length ? accountRows : billedUsage, (r) => r.accountId, total);

  const byAttribution: AiAttributionSummary[] = [];
  const dims = new Set<string>(input.attributionTags);
  for (const r of records) if (r.attributionDimension) dims.add(r.attributionDimension);
  for (const dim of dims) {
    const rows = records.filter((r) => r.view === "attribution" && r.attributionDimension === dim);
    const dimTotal = rows.reduce((s, r) => s + (r.cost ?? 0), 0);
    const attributed = rows.reduce((s, r) => s + (attributionLabel(r, dim) === "unattributed" ? 0 : r.cost ?? 0), 0);
    // Spend not covered by attribution rows at all is unattributed too.
    const base = Math.max(total, dimTotal);
    const buckets = bucketize(rows, (r) => attributionLabel(r, dim), base);
    const missing = base - dimTotal;
    if (missing > 0.005) {
      const u = buckets.find((b) => b.key === "unattributed");
      if (u) {
        u.billedCost = round2(u.billedCost + missing);
        u.share = base > 0 ? Math.round((u.billedCost / base) * 1000) / 1000 : 0;
      } else {
        buckets.push({
          key: "unattributed",
          label: "unattributed",
          billedCost: round2(missing),
          inputTokens: 0,
          outputTokens: 0,
          invocations: 0,
          share: base > 0 ? Math.round((missing / base) * 1000) / 1000 : 0,
        });
      }
    }
    const unattributedCost = round2(base - attributed);
    byAttribution.push({
      dimension: dim,
      buckets: buckets.sort((a, b) => b.billedCost - a.billedCost),
      unattributedCost,
      unattributedShare: base > 0 ? Math.round((unattributedCost / base) * 1000) / 1000 : 0,
    });
  }

  const dailyMap = new Map<string, number>();
  for (const r of billedUsage) {
    if (r.period.includes("/")) continue;
    dailyMap.set(r.period, (dailyMap.get(r.period) ?? 0) + (r.cost ?? 0));
  }
  const daily: AiForecastPoint[] = [...dailyMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, value]) => ({ date, value: round2(value) }));

  const estimated = metered.reduce((s, r) => s + (r.estimatedCost ?? 0), 0);
  const unpricedTokens = metered
    .filter((r) => r.estimatedCost === undefined)
    .reduce((s, r) => s + (r.inputTokens ?? 0) + (r.outputTokens ?? 0), 0);
  const gap = total - estimated;

  const forecast = forecastSpend(daily, { basisDays: input.window.days, monthlyGrowthRate: input.growthRate ?? 0 });
  return {
    currency: input.currency,
    window: input.window,
    total: round2(total),
    monthlyRunRate: input.window.days > 0 ? round2((total / input.window.days) * 30) : 0,
    byModel,
    byAttribution,
    byRegion,
    byAccount,
    daily,
    reconciliation: {
      billed: round2(total),
      estimated: round2(estimated),
      gap: round2(gap),
      gapPercent: total > 0 ? Math.round((gap / total) * 1000) / 10 : 0,
      unpricedTokens,
      note:
        "Billed = Cost Explorer (truth). Estimated = CloudWatch tokens × USD list prices for models in the price table only; " +
        "models without a verified price, discounts, credits, cross-region inference uplift and currency differences all widen the gap.",
    },
    ...(forecast ? { forecast } : {}),
  };
}

/** Monthly token volumes per model/region from CloudWatch records (window normalised to 30 days). */
export function deriveUsage(records: AiSpendRecord[], windowDays: number): ModelUsage[] {
  const f = windowDays > 0 ? 30 / windowDays : 1;
  const m = new Map<string, ModelUsage>();
  const billed = new Map<string, number>();
  for (const r of dedupeRecords(records)) {
    if (r.view === "usage" && r.source === "bedrock-cost-explorer" && r.cost) {
      const k = `${r.model}|${r.region}`;
      billed.set(k, (billed.get(k) ?? 0) + r.cost);
    }
    if (r.source !== "bedrock-cloudwatch" && r.source !== "fixture") continue;
    if (r.source === "fixture" && r.view !== "usage") continue;
    if (r.inputTokens === undefined && r.outputTokens === undefined) continue;
    const k = `${r.model}|${r.region}|${r.accountId}`;
    const u = m.get(k) ?? { model: r.model, region: r.region, accountId: r.accountId, monthlyInputTokens: 0, monthlyOutputTokens: 0, monthlyInvocations: 0 };
    u.monthlyInputTokens += (r.inputTokens ?? 0) * f;
    u.monthlyOutputTokens += (r.outputTokens ?? 0) * f;
    u.monthlyInvocations += (r.invocations ?? 0) * f;
    m.set(k, u);
  }
  return [...m.values()].map((u) => {
    const b = billed.get(`${u.model}|${u.region}`);
    return {
      ...u,
      monthlyInputTokens: Math.round(u.monthlyInputTokens),
      monthlyOutputTokens: Math.round(u.monthlyOutputTokens),
      monthlyInvocations: Math.round(u.monthlyInvocations),
      ...(b !== undefined ? { monthlyBilledCost: round2(b * f) } : {}),
    };
  });
}

export function withEstimate(r: Omit<AiSpendRecord, "dedupeKey" | "estimatedCost">, t: PriceTable = bedrockPrices()): AiSpendRecord {
  const est =
    r.inputTokens !== undefined || r.outputTokens !== undefined
      ? estimateTokenCost(r.model, r.region, r.inputTokens ?? 0, r.outputTokens ?? 0, t)
      : undefined;
  const base = { ...r, ...(est !== undefined ? { estimatedCost: Math.round(est * 10000) / 10000 } : {}) };
  return { ...base, dedupeKey: dedupeKeyFor(base) };
}
