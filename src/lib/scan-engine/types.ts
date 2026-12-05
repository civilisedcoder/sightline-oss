/**
 * Sightline finding model — accuracy-first, read-only posture findings.
 */

export type Severity = "critical" | "high" | "medium" | "low" | "info";
export type Pillar = "security" | "reliability" | "cost";
/** "realised": an IaC change merged and billing data confirmed the saving (Phase 2). */
export type FindingStatus = "open" | "resolved" | "suppressed" | "realised";

/**
 * How credentials are obtained for a scan.
 * - local: ambient AWS credential chain (env / profile / instance role)
 * - saas-assume-role: STS AssumeRole into customer role with ExternalId
 * - in-account: same as local for v0 (scanner runs inside customer account)
 */
export type CredentialMode = "local" | "saas-assume-role" | "in-account";

export type Evidence =
  | string
  | {
      summary: string;
      raw?: unknown;
      links?: string[];
    };

export interface Finding {
  id: string;
  title: string;
  severity: Severity;
  pillar: Pillar;
  resourceArn?: string;
  resourceType?: string;
  region: string;
  accountId: string;
  /** Account name from AWS Organizations (org scans only). */
  accountName?: string;
  evidence: Evidence;
  fixGuidance: string;
  status: FindingStatus;
  checkId: string;
  /** Resource tags as reported by AWS (cost checks that list them). */
  tags?: Record<string, string>;
  /**
   * Deterministic economics supplied by the check itself (RDS / ECS / EKS).
   * monthlyCost null = saving unknown (no verified price); never guessed.
   */
  costHint?: CostHint;
}

export interface CostHint {
  /** Current monthly cost of what the recommendation removes, USD list price; null = unknown. */
  monthlyCost: number | null;
  /** Share of monthlyCost saved by the recommendation. */
  savingPercent: number;
  category: "idle" | "rightsize" | "architecture" | "commitment" | "storage";
  confidence: number;
  risk: "very-low" | "low" | "medium" | "high";
  effort: "minutes" | "hours" | "days" | "project";
  lookbackDays: number;
  /** One line on how the figure was derived (or why it is unknown). */
  basis: string;
}

/** Temporary or ambient AWS credentials passed into checks (never logged). */
export interface AwsCredentialProvider {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

/**
 * Where a check runs.
 * - regional: executed once per scanned region (EC2, ELB, CloudWatch, Access Analyzer)
 * - global: executed once per scan (IAM, S3 bucket listing); never fanned out per region
 */
export type CheckScope = "regional" | "global";

export interface ScanContext {
  /**
   * Region this check invocation targets. For regional checks this is one of
   * the scan's regions; for global checks it is the scan's home region.
   */
  region: string;
  accountId?: string;
  /** When true, checks must not call AWS — return fixtures only. */
  useFixtures?: boolean;
  credentialMode?: CredentialMode;
  /** Optional explicit credentials (e.g. from AssumeRole). */
  credentials?: AwsCredentialProvider;
  /** Account name from AWS Organizations when known (org scans). */
  accountName?: string;
}

export interface Check {
  id: string;
  name: string;
  pillar: Pillar;
  description: string;
  /** regional = run per scanned region; global = run once per scan. */
  scope: CheckScope;
  /**
   * Execute a read-only check. Must never mutate AWS resources.
   */
  run(ctx: ScanContext): Promise<Finding[]>;
}

/** How the region list for a scan was chosen. */
export type RegionSource =
  | "request"
  | "env"
  | "discovered"
  | "home-region-fallback"
  | "fixture";

export type ScanRunStatus = "running" | "succeeded" | "partial" | "failed";
export type RegionRunStatus = "succeeded" | "partial" | "failed";

export interface CheckError {
  checkId: string;
  message: string;
}

/** Outcome of the regional checks in one region. */
export interface RegionScanStatus {
  region: string;
  /** Set on org scans: the account this region status belongs to. */
  accountId?: string;
  status: RegionRunStatus;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  checksRun: number;
  checksFailed: number;
  findingCount: number;
  opportunityCount: number;
  potentialMonthlySaving: number;
  errors: CheckError[];
}

/** Outcome of the global (once-per-scan) checks. */
export interface GlobalScanStatus {
  status: RegionRunStatus;
  checksRun: number;
  checksFailed: number;
  findingCount: number;
  errors: CheckError[];
}

/** Whether a scan covered one account or many accounts of an AWS Organization. */
export type ScanScope = "account" | "organization";

/** How the account list of an org scan was chosen. */
export type AccountSource = "request" | "discovered" | "fixture";

/** Outcome of one account (all its regions + global checks) in a scan. */
export interface AccountScanStatus {
  accountId: string;
  accountName?: string;
  status: RegionRunStatus;
  /** Member role assumed in this account (org scans). Never contains secrets. */
  roleArn?: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  regions: string[];
  regionSource?: RegionSource;
  regionWarning?: string;
  regionStatuses: RegionScanStatus[];
  global: GlobalScanStatus;
  counts: {
    findings: number;
    opportunities: number;
    regionsSucceeded: number;
    regionsPartial: number;
    regionsFailed: number;
  };
  potentialMonthlySaving: number;
  /** Month-to-date spend for this account from Cost Explorer, when known. */
  monthlySpend?: number;
  /** Account-level errors (e.g. sts:AssumeRole denied). */
  errors: CheckError[];
}

/** Organization metadata recorded on org-scope ScanRuns. */
export interface OrganizationScanInfo {
  organizationId?: string;
  managementAccountId?: string;
  memberRoleName: string;
  accountSource: AccountSource;
  /** ACTIVE accounts returned by discovery (0 when discovery was skipped/failed). */
  discoveredAccounts: number;
  selectedAccounts: number;
  includeAccounts?: string[];
  excludeAccounts?: string[];
  ouIds?: string[];
  /** e.g. ListAccounts denied, explicit account not ACTIVE in the org. */
  warning?: string;
  /** Where per-account spend came from. */
  billingSource?: "payer-linked-account" | "per-account" | "mixed" | "fixture";
}

/**
 * One scan of one AWS account (or many accounts of an Organization) across a
 * list of regions. Kept in memory + `.data/scan-runs.json` for now (database
 * in a later slice).
 */
/** Module a scan ran for ("all" = legacy combined scan). */
export type ScanModule = "all" | "aws" | "llm";

export interface ScanRun {
  id: string;
  /** Absent on legacy runs (= "all"). */
  module?: ScanModule;
  startedAt: string;
  finishedAt?: string;
  status: ScanRunStatus;
  mode: "live" | "fixture";
  credentialMode: CredentialMode;
  accountId: string;
  accountLabel?: string;
  connectionId?: string;
  /** Region used for STS, DescribeRegions and global checks. */
  homeRegion: string;
  regions: string[];
  regionSource: RegionSource;
  /** e.g. DescribeRegions denied → fell back to home region. */
  regionWarning?: string;
  concurrency: number;
  checkIds: string[];
  /**
   * Single account: that account's regions. Org scans: every account × region
   * pair (each entry carries `accountId`).
   */
  regionStatuses: RegionScanStatus[];
  /** Single account: global checks. Org scans: aggregated across accounts. */
  global: GlobalScanStatus;
  counts: {
    findings: number;
    opportunities: number;
    regionsSucceeded: number;
    regionsPartial: number;
    regionsFailed: number;
    accountsSucceeded?: number;
    accountsPartial?: number;
    accountsFailed?: number;
  };
  /** "account" (default) or "organization". */
  scope?: ScanScope;
  /** Per-account status (one entry for single-account scans). */
  accounts?: AccountScanStatus[];
  /** Accounts scanned in parallel (org scans). */
  accountConcurrency?: number;
  organization?: OrganizationScanInfo;
}

export interface ScanResult {
  /** Module the scan ran for; absent = "all". */
  module?: ScanModule;
  findings: Finding[];
  /** FinOps cost opportunities ranked separately from security findings. */
  opportunities: import("./cost-opportunity").CostOpportunity[];
  costSummary?: import("./cost-opportunity").CostSummary;
  scannedAt: string;
  /** Home region (kept for backwards compatibility; see `regions`). */
  region: string;
  /** Every region scanned by regional checks. */
  regions: string[];
  accountId: string;
  /** live = real AWS calls; fixture = demo data */
  mode: "live" | "fixture";
  credentialMode: CredentialMode;
  checkIds: string[];
  connectionId?: string;
  accountLabel?: string;
  /** "account" (default) or "organization". */
  scope?: ScanScope;
  /** Accounts covered by the scan (one entry for single-account scans). */
  accounts?: { accountId: string; accountName?: string }[];
  /** Present when Cost Explorer fell back to fixtures or partial data. */
  billingWarning?: string;
  /** Run record: per-region status, errors and counts. */
  scanRun: ScanRun;
  /** AI Spend (Bedrock first): records, summary, usage for scenarios. */
  aiSpend?: import("@/lib/ai-spend/types").AiSpendResult;
  /** List prices every saving in this scan used (synced price version or the bundled tables). */
  pricing?: import("@/lib/pricing/types").PricingStamp;
}
