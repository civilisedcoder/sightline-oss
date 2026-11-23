/**
 * AI Spend model: every AI cost in one place, attributed, reconciled.
 *
 * Billed cost (Cost Explorer) is the source of truth. Token-derived cost from
 * the versioned list-price table is an ESTIMATE and is always shown alongside
 * the billed figure with the gap between them.
 */

import type { AwsCredentialProvider, Finding } from "@/lib/scan-engine/types";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import type { InvocationLogSummary } from "./sources/bedrock/invocation-logs/collect";

export type { InvocationLogSummary };

/** Where a record came from. Only Bedrock sources are implemented today. */
export type AiSpendSourceKind =
  | "bedrock-cost-explorer"
  | "bedrock-cloudwatch"
  | "bedrock-invocation-logs"
  | "openai-usage"
  | "anthropic-usage"
  | "openrouter-usage"
  | "litellm"
  | "otel"
  | "fixture";

export type AttributionKey = "app" | "team" | "customer" | "developer";
/** Known slots plus any other configured tag key (e.g. "cost-center"). */
export type AiAttribution = ({ [K in AttributionKey]?: string } & { [key: string]: string | undefined }) | "unattributed";

/**
 * What a record measures, so totals never double count:
 * - usage: the billed (or metered) spend itself — totals and trends sum these
 * - attribution: the same spend re-grouped by a tag/profile (never added to totals)
 * - account: the same spend re-grouped by linked account (org scope)
 */
export type AiSpendView = "usage" | "attribution" | "account";

export interface AiSpendRecord {
  source: AiSpendSourceKind;
  view: AiSpendView;
  provider: string;
  /** Model display name when known, else the raw model id / "unidentified". */
  model: string;
  modelId?: string;
  region: string;
  accountId: string;
  /** YYYY-MM-DD (daily) or YYYY-MM-DD/YYYY-MM-DD (window). */
  period: string;
  inputTokens?: number;
  outputTokens?: number;
  invocations?: number;
  /** Billed cost (Cost Explorer) in the account's billing currency. */
  cost?: number;
  /** Token-derived list-price estimate (USD list prices). */
  estimatedCost?: number;
  currency: string;
  usageType?: string;
  /** Tag key used for an attribution record (e.g. "team"). */
  attributionDimension?: string;
  attribution: AiAttribution;
  dedupeKey: string;
}

export interface AiSpendBucket {
  key: string;
  label: string;
  billedCost: number;
  estimatedCost?: number;
  inputTokens: number;
  outputTokens: number;
  invocations: number;
  share: number;
}

export interface AiSpendReconciliation {
  /** Cost Explorer billed total for the window (truth). */
  billed: number;
  /** Token × list price for models in the price table. */
  estimated: number;
  /** billed − estimated (positive: billed is higher than list-price estimate). */
  gap: number;
  gapPercent: number;
  /** Token volume belonging to models with no verified list price. */
  unpricedTokens: number;
  note: string;
}

export interface AiForecastPoint {
  date: string;
  value: number;
}

export interface AiSpendForecast {
  kind: "projection";
  method: "linear-trend";
  basisDays: number;
  /** Cost per day change from the fitted trend. */
  slopePerDay: number;
  monthlyGrowthRate: number;
  next30Days: number;
  next90Days: number;
  annualised: number;
  points: AiForecastPoint[];
  note: string;
}

export interface AiAttributionSummary {
  dimension: string;
  buckets: AiSpendBucket[];
  unattributedCost: number;
  unattributedShare: number;
}

export interface AiSpendSummary {
  currency: string;
  window: { start: string; end: string; days: number };
  /** Billed total over the window. */
  total: number;
  /** Billed total normalised to 30 days. */
  monthlyRunRate: number;
  byModel: AiSpendBucket[];
  byAttribution: AiAttributionSummary[];
  byRegion: AiSpendBucket[];
  byAccount: AiSpendBucket[];
  daily: AiForecastPoint[];
  reconciliation: AiSpendReconciliation;
  forecast?: AiSpendForecast;
}

/** Per-model monthly token volumes used by what-if scenarios. */
export interface ModelUsage {
  model: string;
  region: string;
  accountId?: string;
  monthlyInputTokens: number;
  monthlyOutputTokens: number;
  monthlyInvocations: number;
  /** Billed monthly cost for this model when CE lines could be matched. */
  monthlyBilledCost?: number;
}

export interface AiSpendResult {
  generatedAt: string;
  mode: "live" | "fixture";
  sources: { kind: AiSpendSourceKind; status: "ok" | "partial" | "denied" | "skipped"; detail?: string }[];
  records: AiSpendRecord[];
  summary: AiSpendSummary;
  usage: ModelUsage[];
  opportunities: CostOpportunity[];
  /** Permission / collection problems (info severity). Never fail the scan. */
  findings: Finding[];
  priceTable: { version: string; source: string; kind: "list-prices"; models: number };
  /** Attribution tag keys requested (SIGHTLINE_AI_ATTRIBUTION_TAGS). */
  attributionTags: string[];
  /** Bedrock invocation-log enrichment coverage (only when SIGHTLINE_BEDROCK_INVOCATION_LOGS is on). */
  invocationLogs?: InvocationLogSummary;
}

/** One account to collect for (credentials already assumed). */
export interface AiSpendTarget {
  accountId: string;
  accountName?: string;
  regions: string[];
  credentials?: AwsCredentialProvider;
}

export interface AiSpendCollectContext {
  targets: AiSpendTarget[];
  /** Credentials for Cost Explorer (payer in org scope; else the account). */
  billingCredentials?: AwsCredentialProvider;
  scope: "account" | "organization";
  lookbackDays: number;
  attributionTags: string[];
  currency: string;
  now?: Date;
}

export interface AiSpendCollection {
  records: AiSpendRecord[];
  findings: Finding[];
  sources: AiSpendResult["sources"];
  /** modelId → display name (bedrock:ListFoundationModels / inference profiles). */
  modelNames: Map<string, string>;
  invocationLogs?: InvocationLogSummary;
}

/**
 * A pluggable AI spend source. Bedrock is implemented. OpenAI, Anthropic,
 * OpenRouter, LiteLLM and OpenTelemetry ingestion live under llm-usage
 * (see README); they are not Bedrock bill collectors.
 */
export interface AiSpendSource {
  id: string;
  provider: string;
  /** Read-only permissions / scopes the source needs (shown in docs and findings). */
  requiredPermissions: string[];
  collect(ctx: AiSpendCollectContext): Promise<AiSpendCollection>;
}
