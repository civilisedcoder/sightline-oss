/**
 * Cost data layer: daily cost grouped by one dimension, from CUR 2.0 (Athena)
 * when the customer has deployed the in-account export, otherwise Cost
 * Explorer. Pure types; no AWS imports.
 */

/** Dimensions a cost query may group or filter by. Closed allow-list. */
export const COST_DIMENSIONS = [
  "service",
  "account",
  "region",
  "usage_type",
  "resource_id",
  "tag",
  "vtag",
  "provider",
  "ai_model",
  "ai_developer",
  "ai_team",
  "ai_app",
  "ai_source",
] as const;
export type CostDimension = (typeof COST_DIMENSIONS)[number];
export const isCostDimension = (v: unknown): v is CostDimension =>
  typeof v === "string" && (COST_DIMENSIONS as readonly string[]).includes(v);

/**
 * AI spend dimensions. Only reconciled LLM usage lines (ee/lib/llm-usage/
 * cost-source.ts) carry them; AWS and custom-provider lines read as empty
 * ("(none)" when grouped), so filtering on one selects AI spend only.
 */
export const AI_DIMENSIONS = ["ai_model", "ai_developer", "ai_team", "ai_app", "ai_source"] as const;
export type AiDimension = (typeof AI_DIMENSIONS)[number];
export const isAiDimension = (v: unknown): v is AiDimension => typeof v === "string" && (AI_DIMENSIONS as readonly string[]).includes(v);

/**
 * Physical AWS billing columns: everything except "vtag" (computed from rules),
 * "provider" (AWS vs imported custom providers vs AI vendors) and the AI
 * dimensions; those are resolved in queryCosts before CUR or Cost Explorer
 * sees the query.
 */
export type BillingDimension = Exclude<CostDimension, "vtag" | "provider" | AiDimension>;

/** Value of the "provider" dimension for AWS billing rows. */
export const AWS_PROVIDER = "AWS";

/**
 * unblended / net_unblended: cash view. amortized / net_amortized: RI and
 * Savings Plan fees spread over the usage they cover (CUR Query Library and
 * Cloud Intelligence Dashboards definitions; Cost Explorer AmortizedCost /
 * NetAmortizedCost).
 */
export const COST_METRICS = ["unblended", "net_unblended", "amortized", "net_amortized"] as const;
export type CostMetric = (typeof COST_METRICS)[number];

/** Separator between the two group values when grouping by two dimensions. */
export const GROUP_SEP = " · ";

/**
 * "custom": only imported custom-provider rows answered the query (no AWS query ran).
 * "ai": only AI spend (reconciled LLM usage) answered it.
 */
export type CostSource = "cur" | "cost-explorer" | "fixture" | "custom" | "ai";

export interface CostQuery {
  /** Inclusive start date, YYYY-MM-DD. */
  start: string;
  /** Exclusive end date, YYYY-MM-DD. */
  end: string;
  groupBy: CostDimension;
  /** Optional second group-by dimension (row groups become "a · b"). */
  groupBy2?: CostDimension;
  /** Virtual tag id, required when grouping or filtering by "vtag". */
  vtagId?: string;
  /** Resolved server-side from vtagId before the query runs (never from the client). */
  vtag?: import("@/lib/allocation/virtual-tags").VirtualTag;
  /** Required when groupBy is "tag" or a tag filter is used. */
  tagKey?: string;
  /** Exact-match filters (OR within a dimension, AND across dimensions). */
  filters: Partial<Record<CostDimension, string[]>>;
  /**
   * Filter expression conditions that don't fit `filters` (OR across
   * dimensions, NOT, LIKE, several tag keys): an OR of AND groups of virtual
   * tag conditions, ANDed with `filters`. Compiled from `filter=` by
   * src/lib/filter-lang; evaluated by the same CUR SQL / Cost Explorer /
   * in-memory paths as virtual tag rules.
   */
  where?: import("@/lib/filter-lang/syntax").FilterWhere;
  /** The filter expression as the caller wrote it (echoed back; display only). */
  filterExpression?: string;
  metric: CostMetric;
  /** Max groups returned (the rest are folded into "Other"). */
  limit: number;
}

export interface CostRow {
  date: string; // YYYY-MM-DD
  group: string;
  cost: number;
}

export interface CostGroupTotal {
  group: string;
  total: number;
}

export interface CostQueryResult {
  source: CostSource;
  query: CostQuery;
  currency: string;
  rows: CostRow[];
  groups: CostGroupTotal[];
  total: number;
  dates: string[];
  warnings: string[];
  /** Athena bytes scanned (CUR only), for transparency on query cost. */
  bytesScanned?: number;
  /** Imported custom providers whose rows are included in the result. */
  customProviders?: string[];
  /** Reconciled LLM / AI spend included in the result (set when an AI source is attached). */
  aiSpend?: AiSpendSummary;
}

export interface AiSpendSummary {
  /** AI spend counted in this result (after filters), in the result currency. */
  total: number;
  /** Billing vendors (the "provider" value) with AI spend in the result. */
  providers: string[];
  /**
   * Bedrock usage seen through a gateway or telemetry (USD, in range, before
   * filters). Never added: Bedrock is already on the AWS bill (CUR / Cost Explorer).
   */
  bedrockExcluded: number;
  /** Lower-signal cost removed by reconciliation (USD, in range, before filters). */
  overlapRemoved: number;
  /** LLM usage sources read, with errors (never keys). */
  sources: { name: string; provider: string; ok: boolean; error?: string }[];
}

export class CostQueryError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}
