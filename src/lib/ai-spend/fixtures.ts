/**
 * SAMPLE AI spend for fixture / demo scans. Fictional usage, deterministic.
 * Token volumes are illustrative; billed costs are made up to show the
 * reconciliation gap (e.g. an unpriced model, list vs billed differences).
 */
import { round2 } from "@/lib/scan-engine/cost-opportunity";
import { withEstimate } from "./summarise";
import type { AiSpendRecord, InvocationLogSummary } from "./types";
import { allocateInvocationCosts, type BilledRow } from "./sources/bedrock/invocation-logs/allocate";
import type { UsageSlice } from "./sources/bedrock/invocation-logs/parse";
import { lookbackRange } from "./sources/bedrock";

interface FixtureModel {
  model: string;
  modelId: string;
  usageType: string;
  region: string;
  slot: "a" | "b";
  /** Tokens over 30 days. */
  input: number;
  output: number;
  invocations: number;
  /** Billed per 30 days (sample). */
  billed30: number;
  attribution: { app: string; team: string; customer?: string } | "unattributed";
  /** Share of this model's spend that carries tags. */
  tagged: number;
}

export const FIXTURE_AI_MODELS: FixtureModel[] = [
  {
    model: "Mistral Large 3",
    modelId: "sample.mistral-large-3",
    usageType: "USE1-MistralLarge3-tokens (sample)",
    region: "us-east-1",
    slot: "a",
    input: 1_200_000_000,
    output: 300_000_000,
    invocations: 1_450_000,
    billed30: 1062.4,
    attribution: { app: "support-bot", team: "cx-platform", customer: "shared" },
    tagged: 0.9,
  },
  {
    model: "Claude Sonnet 4.6",
    modelId: "sample.claude-sonnet",
    usageType: "USE1-ClaudeSonnet4.6-tokens (sample)",
    region: "us-east-1",
    slot: "a",
    input: 250_000_000,
    output: 50_000_000,
    invocations: 210_000,
    billed30: 1395.0,
    attribution: { app: "code-review", team: "dev-productivity" },
    tagged: 0.6,
  },
  {
    model: "NVIDIA Nemotron 3 Super 120B A12B",
    modelId: "sample.nemotron-3-super",
    usageType: "USW2-NVIDIANemotron3Super120BA12B-tokens (sample)",
    region: "us-west-2",
    slot: "b",
    input: 800_000_000,
    output: 200_000_000,
    invocations: 900_000,
    billed30: 251.5,
    attribution: { app: "doc-search", team: "search", customer: "acme-retail" },
    tagged: 0.8,
  },
  {
    model: "GLM 5",
    modelId: "sample.glm-5",
    usageType: "USW2-GLM5-tokens (sample)",
    region: "us-west-2",
    slot: "b",
    input: 300_000_000,
    output: 60_000_000,
    invocations: 120_000,
    billed30: 492.0,
    attribution: "unattributed",
    tagged: 0,
  },
];

export const FIXTURE_ATTRIBUTION_TAGS = ["app", "team", "customer"];

/** Linear growth over the window: day weight from 0.8 → 1.2 (sums to `days`). */
function weight(i: number, days: number): number {
  return days <= 1 ? 1 : 0.8 + (0.4 * i) / (days - 1);
}

export function fixtureAiSpendRecords(opts: {
  accountA: string;
  accountB: string;
  payerAccountId: string;
  scope: "account" | "organization";
  lookbackDays: number;
  attributionTags: string[];
  currency: string;
  now?: Date;
}): AiSpendRecord[] {
  const days = opts.lookbackDays;
  const { start, end, startDate } = lookbackRange(days, opts.now);
  const f = days / 30;
  const out: AiSpendRecord[] = [];
  for (const m of FIXTURE_AI_MODELS) {
    const accountId = m.slot === "a" ? opts.accountA : opts.accountB;
    out.push(
      withEstimate({
        source: "bedrock-cloudwatch",
        view: "usage",
        provider: "aws-bedrock",
        model: m.model,
        modelId: m.modelId,
        region: m.region,
        accountId,
        period: `${start}/${end}`,
        inputTokens: Math.round(m.input * f),
        outputTokens: Math.round(m.output * f),
        invocations: Math.round(m.invocations * f),
        currency: "USD",
        attribution: m.attribution,
      })
    );
    const perDay = m.billed30 / 30;
    for (let i = 0; i < days; i++) {
      const date = new Date(startDate.getTime() + i * 86400000).toISOString().slice(0, 10);
      const cost = round2(perDay * weight(i, days));
      out.push(
        withEstimate({
          source: "bedrock-cost-explorer",
          view: "usage",
          provider: "aws-bedrock",
          model: m.model,
          region: m.region,
          accountId: opts.payerAccountId,
          period: date,
          cost,
          currency: opts.currency,
          usageType: m.usageType,
          attribution: "unattributed",
        })
      );
      if (opts.scope === "organization") {
        out.push(
          withEstimate({
            source: "bedrock-cost-explorer",
            view: "account",
            provider: "aws-bedrock",
            model: m.model,
            region: "global",
            accountId,
            period: date,
            cost,
            currency: opts.currency,
            usageType: m.usageType,
            attribution: "unattributed",
          })
        );
      }
      for (const dim of opts.attributionTags) {
        const value = m.attribution === "unattributed" ? undefined : (m.attribution as Record<string, string | undefined>)[dim];
        const tagged = value ? round2(cost * m.tagged) : 0;
        if (tagged > 0) {
          out.push(
            withEstimate({
              source: "bedrock-cost-explorer",
              view: "attribution",
              provider: "aws-bedrock",
              model: m.model,
              region: "global",
              accountId: opts.payerAccountId,
              period: date,
              cost: tagged,
              currency: opts.currency,
              usageType: m.usageType,
              attributionDimension: dim,
              attribution: { [dim]: value },
            })
          );
        }
        const rest = round2(cost - tagged);
        if (rest > 0) {
          out.push(
            withEstimate({
              source: "bedrock-cost-explorer",
              view: "attribution",
              provider: "aws-bedrock",
              model: m.model,
              region: "global",
              accountId: opts.payerAccountId,
              period: date,
              cost: rest,
              currency: opts.currency,
              usageType: m.usageType,
              attributionDimension: dim,
              attribution: "unattributed",
            })
          );
        }
      }
    }
  }
  return out;
}

/**
 * SAMPLE invocation-log enrichment for the demo: Claude Sonnet 4.6 billed rows
 * (input/output split 50/50, as at list price for the sample token mix) joined
 * to fictional logged usage with requestMetadata "feature" and two principals.
 * Logs cover 92% of the tokens CloudWatch counted, so 8% stays unattributed.
 */
export function fixtureInvocationLogs(opts: { accountId: string; payerAccountId: string; lookbackDays: number; currency: string; now?: Date }): {
  records: AiSpendRecord[];
  summary: InvocationLogSummary;
} {
  const m = FIXTURE_AI_MODELS.find((x) => x.model === "Claude Sonnet 4.6")!;
  const days = opts.lookbackDays;
  const { startDate } = lookbackRange(days, opts.now);
  const service = `${m.model} (Amazon Bedrock Edition)`;
  const rows: BilledRow[] = [];
  const slices: UsageSlice[] = [];
  const cw = new Map<string, number>();
  const mix: { meta: Record<string, string>; principal: string; share: number }[] = [
    { meta: { feature: "code-review", team: "dev-productivity" }, principal: "code-review-svc/worker", share: 0.55 },
    { meta: { feature: "pr-summary", team: "dev-productivity" }, principal: "code-review-svc/worker", share: 0.27 },
    { meta: {}, principal: "jane.doe", share: 0.1 },
  ];
  let lines = 0;
  for (let i = 0; i < days; i++) {
    const day = new Date(startDate.getTime() + i * 86400000).toISOString().slice(0, 10);
    const cost = round2((m.billed30 / 30) * weight(i, days));
    rows.push({ day, service, usageType: "USE1-MP:USE1_InputTokenCount-Units", cost: round2(cost / 2) });
    rows.push({ day, service, usageType: "USE1-MP:USE1_OutputTokenCount-Units", cost: round2(cost - round2(cost / 2)) });
    const input = (m.input / 30) * weight(i, days);
    const output = (m.output / 30) * weight(i, days);
    cw.set(`${day}|${opts.accountId}|${m.region}|${m.modelId}|input`, Math.round(input));
    cw.set(`${day}|${opts.accountId}|${m.region}|${m.modelId}|output`, Math.round(output));
    for (const x of mix) {
      const n = Math.round((m.invocations / 30) * weight(i, days) * x.share);
      lines += n;
      slices.push({
        day,
        accountId: opts.accountId,
        region: m.region,
        modelId: m.modelId,
        bareModelId: m.modelId,
        scope: "regional",
        principal: x.principal,
        metadata: x.meta,
        invocations: n,
        tokens: { input: Math.round(input * x.share), output: Math.round(output * x.share), cache_read: 0, cache_write: 0 },
      });
    }
  }
  const { records, stats } = allocateInvocationCosts({
    slices,
    rows,
    resolveLogModel: () => m.model,
    resolveUsageTypeModel: () => undefined,
    cloudWatchTokens: cw,
    metadataKeys: ["feature", "team"],
    currency: opts.currency,
    payerAccountId: opts.payerAccountId,
  });
  return {
    records,
    summary: {
      ...stats,
      mode: "auto",
      sources: [{ accountId: opts.accountId, region: m.region, bucket: "sample-bedrock-invocation-logs", prefix: "bedrock", status: "ok", objectsRead: days * 24, truncated: false }],
      parse: { lines, kept: lines, skipped: { malformed: 0, "not-invocation-log": 0, "missing-fields": 0, "no-tokens": 0, "outside-window": 0 } },
      collapsedSlices: 0,
      note: "Sample data: fictional invocation logs joined to the sample Claude Sonnet 4.6 bill.",
    },
  };
}
