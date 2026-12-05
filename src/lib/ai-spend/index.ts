/**
 * AI Spend: collect (sources) → dedupe/reconcile/summarise → scenarios → opportunities.
 */
import type { Finding } from "@/lib/scan-engine/types";
import { bedrockPrices } from "./pricing";
import { emitAiSpendOpportunities } from "./opportunities";
import { enabledAiSpendSources } from "./registry";
import { deriveUsage, summariseAiSpend } from "./summarise";
import { FIXTURE_ATTRIBUTION_TAGS, fixtureAiSpendRecords, fixtureInvocationLogs } from "./fixtures";
import { lookbackRange } from "./sources/bedrock";
import type { AiSpendCollectContext, AiSpendRecord, AiSpendResult, AiSpendSource, AiSpendTarget } from "./types";

export * from "./types";
export { BEDROCK_PRICES, bedrockPrices, lookupPrice, estimateTokenCost, cheaperSameFamily } from "./pricing";
export { runScenario, forecastSpend } from "./scenarios";
export type { ScenarioRequest, ScenarioResult } from "./scenarios";
export { PLANNED_AI_SPEND_SOURCES } from "./registry";
export { BEDROCK_AI_SPEND_ACTIONS } from "./sources/bedrock";
export { BEDROCK_INVOCATION_LOG_ACTIONS } from "./sources/bedrock/invocation-logs/collect";

export const DEFAULT_AI_LOOKBACK_DAYS = 30;

export function aiSpendConfig(env: NodeJS.ProcessEnv = process.env) {
  const tags = (env.SIGHTLINE_AI_ATTRIBUTION_TAGS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[\w.:/=+@ -]{1,128}$/.test(s))
    .slice(0, 5);
  const n = Number.parseInt(env.SIGHTLINE_AI_LOOKBACK_DAYS ?? "", 10);
  const lookbackDays = Number.isFinite(n) ? Math.min(Math.max(n, 7), 90) : DEFAULT_AI_LOOKBACK_DAYS;
  return { attributionTags: tags, lookbackDays };
}

function finish(
  records: AiSpendRecord[],
  findings: Finding[],
  sources: AiSpendResult["sources"],
  ctx: { currency: string; lookbackDays: number; attributionTags: string[]; mode: "live" | "fixture"; accountNames?: Map<string, string>; now?: Date; invocationLogs?: AiSpendResult["invocationLogs"] }
): AiSpendResult {
  const { start, end } = lookbackRange(ctx.lookbackDays, ctx.now);
  const window = { start, end, days: ctx.lookbackDays };
  const summary = summariseAiSpend({ records, currency: ctx.currency, window, attributionTags: ctx.attributionTags });
  const usage = deriveUsage(records, ctx.lookbackDays);
  const opportunities = emitAiSpendOpportunities(usage, {
    currency: ctx.currency,
    lookbackDays: ctx.lookbackDays,
    records,
    accountNames: ctx.accountNames,
  });
  return {
    generatedAt: (ctx.now ?? new Date()).toISOString(),
    mode: ctx.mode,
    sources,
    records,
    summary,
    usage,
    opportunities,
    findings,
    priceTable: { version: bedrockPrices().version, source: bedrockPrices().source, kind: "list-prices", models: bedrockPrices().models.length },
    attributionTags: ctx.attributionTags,
    ...(ctx.invocationLogs ? { invocationLogs: ctx.invocationLogs } : {}),
  };
}

export function fixtureAiSpend(opts: {
  scope: "account" | "organization";
  accounts: { accountId: string; accountName?: string }[];
  payerAccountId: string;
  currency: string;
  now?: Date;
}): AiSpendResult {
  const cfg = aiSpendConfig();
  const tags = cfg.attributionTags.length ? cfg.attributionTags : FIXTURE_ATTRIBUTION_TAGS;
  const a = opts.accounts[0]?.accountId ?? opts.payerAccountId;
  const b = opts.accounts[1]?.accountId ?? a;
  const records = fixtureAiSpendRecords({
    accountA: a,
    accountB: b,
    payerAccountId: opts.payerAccountId,
    scope: opts.scope,
    lookbackDays: cfg.lookbackDays,
    attributionTags: tags,
    currency: opts.currency,
    now: opts.now,
  });
  const logs = fixtureInvocationLogs({ accountId: a, payerAccountId: opts.payerAccountId, lookbackDays: cfg.lookbackDays, currency: opts.currency, now: opts.now });
  records.push(...logs.records);
  return finish(records, [], [{ kind: "fixture", status: "ok", detail: "Sample data — no AWS calls." }], {
    currency: opts.currency,
    lookbackDays: cfg.lookbackDays,
    attributionTags: tags,
    mode: "fixture",
    accountNames: new Map(opts.accounts.filter((x) => x.accountName).map((x) => [x.accountId, x.accountName as string])),
    now: opts.now,
    invocationLogs: logs.summary,
  });
}

export async function collectAiSpend(
  input: Omit<AiSpendCollectContext, "lookbackDays" | "attributionTags"> & { lookbackDays?: number; attributionTags?: string[] },
  sources: AiSpendSource[] = enabledAiSpendSources()
): Promise<AiSpendResult> {
  const cfg = aiSpendConfig();
  const ctx: AiSpendCollectContext = {
    ...input,
    lookbackDays: input.lookbackDays ?? cfg.lookbackDays,
    attributionTags: input.attributionTags ?? cfg.attributionTags,
  };
  const records: AiSpendRecord[] = [];
  const findings: Finding[] = [];
  const statuses: AiSpendResult["sources"] = [];
  let invocationLogs: AiSpendResult["invocationLogs"];
  for (const s of sources) {
    try {
      const c = await s.collect(ctx);
      records.push(...c.records);
      findings.push(...c.findings);
      statuses.push(...c.sources);
      if (c.invocationLogs) invocationLogs = c.invocationLogs;
    } catch (err) {
      // A source must never fail the scan.
      findings.push({
        id: `err-ai-spend-${s.id}`,
        title: `AI Spend source "${s.id}" failed`,
        severity: "info",
        pillar: "cost",
        region: "global",
        accountId: ctx.targets[0]?.accountId ?? "unknown",
        evidence: err instanceof Error ? err.message : String(err),
        fixGuidance: "Re-run the scan; other results are unaffected.",
        status: "open",
        checkId: `ai-spend.${s.id}`,
      });
    }
  }
  return finish(records, findings, statuses, {
    currency: ctx.currency,
    lookbackDays: ctx.lookbackDays,
    attributionTags: ctx.attributionTags,
    mode: "live",
    accountNames: new Map(ctx.targets.filter((t: AiSpendTarget) => t.accountName).map((t) => [t.accountId, t.accountName as string])),
    now: ctx.now,
    invocationLogs,
  });
}
