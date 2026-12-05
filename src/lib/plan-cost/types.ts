/**
 * Terraform plan cost estimate (Infracost-style PR comment). Pure types: no
 * Node, AWS or network imports, so the estimator can be bundled into a
 * GitHub Action / Bitbucket Pipelines step that runs in the customer's CI.
 */

/** The subset of `terraform show -json <planfile>` this estimator reads. */
export interface TerraformPlanJson {
  format_version?: string;
  terraform_version?: string;
  resource_changes?: PlanResourceChange[];
  configuration?: {
    provider_config?: Record<string, { name?: string; full_name?: string; expressions?: Record<string, unknown> }>;
    root_module?: PlanConfigModule;
  };
}

export interface PlanConfigModule {
  resources?: { address?: string; provider_config_key?: string }[];
  module_calls?: Record<string, { module?: PlanConfigModule }>;
}

export interface PlanResourceChange {
  address: string;
  module_address?: string;
  mode?: "managed" | "data";
  type: string;
  name?: string;
  index?: unknown;
  provider_name?: string;
  change: {
    actions: string[];
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    after_unknown?: Record<string, unknown> | boolean | null;
    before_sensitive?: Record<string, unknown> | boolean | null;
    after_sensitive?: Record<string, unknown> | boolean | null;
  };
}

/** high: every component from a verified table, no assumptions. medium: priced, but with a stated assumption. */
export type PriceConfidence = "high" | "medium";

export interface CostComponent {
  label: string;
  /** Monthly cost in USD (list price). */
  monthlyUsd: number;
}

export type PriceOutcome =
  | { kind: "priced"; monthlyUsd: number; components: CostComponent[]; confidence: PriceConfidence; caveats: string[] }
  /** Known to have no direct charge (IAM, security groups, route tables...). */
  | { kind: "free" }
  /** Cost depends on usage the plan can't show (log volume, requests...). */
  | { kind: "usage"; note: string }
  /** Sightline can't price this state (unsupported type, region, class, unknown value...). */
  | { kind: "unpriced"; reason: string };

export type ChangeAction = "create" | "delete" | "update" | "replace" | "no-op";

export interface ResourceEstimate {
  address: string;
  type: string;
  action: ChangeAction;
  region?: string;
  before?: PriceOutcome;
  after?: PriceOutcome;
  /** Display-currency monthly cost before/after, when priced (0 for an absent side). */
  beforeMonthly?: number;
  afterMonthly?: number;
  deltaMonthly?: number;
  confidence?: PriceConfidence;
  /** Short human note: what changed in the priced attributes, or why it is not priced. */
  notes: string[];
}

export interface PlanCostOptions {
  /** Display currency (ISO code). USD needs no rate; anything else needs fxRate. */
  currency: string;
  /** Units of `currency` per 1 USD (e.g. 0.79 for GBP). Required unless currency is USD. */
  fxRate?: number;
  /** Region used when the plan does not reveal one for a resource. */
  defaultRegion?: string;
}

export interface PlanCostReport {
  currency: string;
  fxRate: number;
  /** Changed resources (create/update/replace/delete), priced or not. */
  changes: ResourceEstimate[];
  /** Totals over priced changed resources only (display currency, monthly). */
  beforeMonthly: number;
  afterMonthly: number;
  deltaMonthly: number;
  /** Total priced monthly cost of every managed resource in the plan, before and after. */
  projectBeforeMonthly: number;
  projectAfterMonthly: number;
  /** Changed resources that carry cost Sightline did not price (usage-based or unpriced). */
  unpricedChanges: number;
  /** Count of managed resources (changed or not) that are unpriced or usage-based. */
  unpricedResources: number;
  regions: string[];
  terraformVersion?: string;
  warnings: string[];
  /** Which list prices produced this estimate (synced book version or the bundled tables). */
  pricing?: import("@/lib/pricing/types").PricingStamp;
}
