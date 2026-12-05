import { getCachedCommitments } from "@/lib/commitments/service";
import type { CostOpportunity } from "./cost-opportunity";
import { withPinnedPrices } from "@/lib/pricing/active";
import { refreshActivePriceBook } from "@/lib/pricing/store";
import { getPlatformStore } from "@/lib/platform/store";
import { AsyncLocalStorage } from "async_hooks";
import { randomUUID } from "crypto";
import { STSClient, GetCallerIdentityCommand } from "@aws-sdk/client-sts";
import {
  DEFAULT_MEMBER_ROLE_NAME,
  arnPartition,
  assumeCustomerRole,
  assumeMemberRole,
  isValidRoleName,
  memberRoleArn,
  redactSecret,
} from "@/lib/connect/assume-role";
import {
  connectionKind,
  getActiveConnection,
  getConnection,
  type ConnectionConfig,
} from "@/lib/connect/store";
import {
  InvalidAccountError,
  describeOrganization,
  listActiveAccounts,
  listActiveAccountsInOus,
  organizationsClient,
  parseAccountList,
  parseOuList,
  selectAccounts,
  type OrgAccount,
  type OrganizationInfo,
} from "@/lib/connect/organizations";
import {
  FIXTURE_ORG_SPEND_BY_ACCOUNT,
  fetchBillingAttribution,
  fetchOrgBillingAttribution,
  fixtureAttribution,
  type BillingAttribution,
} from "@/lib/billing";
import { collectAiSpend, fixtureAiSpend, type AiSpendResult } from "@/lib/ai-spend";
import { CHECKS } from "./checks";
import { FIXTURE_FINDINGS } from "./fixtures";
import { ORG_FIXTURE, orgFixtureFindingsFor } from "./org-fixtures";
import {
  accountConcurrency as resolveAccountConcurrency,
  executeOrgScanPlan,
  perAccountRegionConcurrency,
  type AccountDraft,
  type OrgAccountRef,
} from "./org-runner";
import {
  aggregateGlobal,
  organizationStatus,
  overallStatus,
  regionCounts,
  statusFor,
} from "./scan-status";
import { enrichCostOpportunities } from "./enrich-opportunities";
import {
  getSightlineCurrency,
  rankByMonthlySaving,
  round2,
  summariseOpportunities,
} from "./cost-opportunity";
import { GLOBAL_REGION, clientOpts } from "./aws-client";
import { mapWithConcurrency } from "./concurrency";
import {
  explicitRegionSelection,
  fixtureRegionSelection,
  regionConcurrency,
  resolveScanRegions,
  type RegionInput,
} from "./regions";
import type {
  AccountScanStatus,
  AccountSource,
  AwsCredentialProvider,
  Check,
  CheckError,
  CredentialMode,
  Finding,
  GlobalScanStatus,
  RegionScanStatus,
  RegionSource,
  ScanContext,
  ScanResult,
  OrganizationScanInfo,
  ScanRun,
  ScanScope,
  ScanModule,
} from "./types";
import { awsConfig } from "@/lib/aws/endpoint";

export interface RunScanOptions {
  /**
   * Regions to scan (array or comma-separated). "all" forces discovery via
   * ec2:DescribeRegions. Omitted → legacy `region`, then SIGHTLINE_REGIONS,
   * then discovery.
   */
  regions?: RegionInput;
  /** Legacy single region: scanned alone and used as the home region. */
  region?: string;
  /** Max regions scanned in parallel (default SIGHTLINE_REGION_CONCURRENCY or 4, max 10). */
  concurrency?: number;
  checkIds?: string[];
  forceFixtures?: boolean;
  credentialMode?: CredentialMode;
  roleArn?: string;
  externalId?: string;
  connectionId?: string;
  accountLabel?: string;
  /**
   * "organization" scans member accounts of an AWS Organization; default is
   * the connection's kind ("account" when there is no org connection).
   */
  scope?: ScanScope;
  /** Org scans: explicit account ids (array or comma list); skips the full account list. */
  accounts?: string[] | string;
  /** Org scans: only these accounts (overrides the connection's include list). */
  includeAccounts?: string[] | string;
  /** Org scans: never these accounts (merged with the connection's exclude list). */
  excludeAccounts?: string[] | string;
  /** Org scans: only accounts under these OUs / roots (nested OUs included). */
  ouIds?: string[] | string;
  /** Org scans: role assumed in each member account (default SightlineReadOnly). */
  memberRoleName?: string;
  /** Org scans: accounts in parallel (default SIGHTLINE_ACCOUNT_CONCURRENCY or 3, max 10). */
  accountConcurrency?: number;
  /** Pre-assigned ScanRun id (the API reserves it for the in-progress guard). */
  runId?: string;
  /**
   * Which Sightline module the scan is for. "aws" runs the AWS checks only (no
   * AI spend); "llm" collects AI spend only (no AWS resource checks, single
   * account). Default "all" keeps the combined behaviour.
   */
  module?: ScanModule;
}

/** Module the current scan runs for (set by runScan; read by finalise / computeAiSpend). */
const scanModuleContext = new AsyncLocalStorage<ScanModule>();
const currentScanModule = (): ScanModule => scanModuleContext.getStore() ?? "all";

async function resolveAccountId(
  region: string,
  credentials?: AwsCredentialProvider
): Promise<string | undefined> {
  try {
    const sts = new STSClient(awsConfig(clientOpts(region, credentials)));
    const identity = await sts.send(new GetCallerIdentityCommand({}));
    return identity.Account;
  } catch {
    return undefined;
  }
}

async function resolveMode(options: RunScanOptions): Promise<CredentialMode> {
  if (options.credentialMode) return options.credentialMode;
  if (options.roleArn || options.externalId || options.connectionId) {
    return "saas-assume-role";
  }
  const active = await getActiveConnection();
  if (active) return "saas-assume-role";
  return "local";
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ── Plan execution (pure orchestration; unit-tested with fake checks) ──────

export interface ScanPlan {
  accountId: string;
  homeRegion: string;
  regions: string[];
  checks: Check[];
  concurrency: number;
  credentialMode: CredentialMode;
  credentials?: AwsCredentialProvider;
}

export interface ScanPlanOutcome {
  findings: Finding[];
  regionStatuses: RegionScanStatus[];
  global: GlobalScanStatus;
}

async function runChecks(
  checks: Check[],
  ctx: ScanContext
): Promise<{ findings: Finding[]; errors: { check: Check; message: string }[] }> {
  const errors: { check: Check; message: string }[] = [];
  const batches = await Promise.all(
    checks.map(async (check) => {
      try {
        return await check.run(ctx);
      } catch (err) {
        errors.push({ check, message: errorMessage(err) });
        return [] as Finding[];
      }
    })
  );
  return { findings: batches.flat(), errors };
}

function checkErrorFinding(
  check: Check,
  message: string,
  region: string,
  accountId: string,
  idSuffix: string
): Finding {
  return {
    id: `check-error-${check.id}${idSuffix}`,
    title: `Check failed: ${check.name}${region === GLOBAL_REGION ? "" : ` (${region})`}`,
    severity: "info",
    pillar: check.pillar,
    region,
    accountId,
    evidence: `Check "${check.id}" threw in ${region}: ${message}`,
    fixGuidance:
      "Verify IAM permissions for this check (read-only) and that the region is enabled for the account. Re-run after fixing credentials or analyzer setup.",
    status: "open",
    checkId: check.id,
  };
}

/** Make finding ids unique across regions (defensive; checks already scope ids). */
export function ensureUniqueFindingIds(findings: Finding[]): Finding[] {
  const seen = new Map<string, number>();
  return findings.map((f) => {
    const n = seen.get(f.id) ?? 0;
    seen.set(f.id, n + 1);
    if (n === 0) return f;
    let id = `${f.id}-${f.region}`;
    let i = 2;
    while (seen.has(id)) id = `${f.id}-${f.region}-${i++}`;
    seen.set(id, 1);
    return { ...f, id };
  });
}

/**
 * Run global checks once and regional checks once per region with bounded
 * concurrency. A region whose checks all throw is marked failed and reported
 * as a single info finding; it never fails the scan.
 */
export async function executeScanPlan(plan: ScanPlan): Promise<ScanPlanOutcome> {
  const regional = plan.checks.filter((c) => c.scope === "regional");
  const global = plan.checks.filter((c) => c.scope === "global");
  const base = {
    accountId: plan.accountId,
    useFixtures: false,
    credentialMode: plan.credentialMode,
    credentials: plan.credentials,
  };

  const globalPromise = (async (): Promise<{ findings: Finding[]; status: GlobalScanStatus }> => {
    const { findings, errors } = await runChecks(global, { ...base, region: plan.homeRegion });
    const errorFindings = errors.map((e) =>
      checkErrorFinding(e.check, e.message, GLOBAL_REGION, plan.accountId, "")
    );
    const all = [...findings, ...errorFindings];
    return {
      findings: all,
      status: {
        status: statusFor(global.length, errors.length),
        checksRun: global.length,
        checksFailed: errors.length,
        findingCount: all.length,
        errors: errors.map((e) => ({ checkId: e.check.id, message: e.message })),
      },
    };
  })();

  const regionalOutcomes = await mapWithConcurrency(
    plan.regions,
    plan.concurrency,
    async (region): Promise<{ findings: Finding[]; status: RegionScanStatus }> => {
      const startedMs = Date.now();
      const startedAt = new Date(startedMs).toISOString();
      let findings: Finding[] = [];
      let errors: CheckError[] = [];
      let checksFailed = 0;
      try {
        const res = await runChecks(regional, { ...base, region });
        errors = res.errors.map((e) => ({ checkId: e.check.id, message: e.message }));
        checksFailed = res.errors.length;
        const allFailed = regional.length > 0 && checksFailed === regional.length;
        findings = allFailed
          ? [regionErrorFinding(region, plan.accountId, errors)]
          : [
              ...res.findings,
              ...res.errors.map((e) =>
                checkErrorFinding(e.check, e.message, region, plan.accountId, `-${region}`)
              ),
            ];
      } catch (err) {
        // Unexpected orchestration error: fail this region only.
        errors = [{ checkId: "sightline.region", message: errorMessage(err) }];
        checksFailed = regional.length;
        findings = [regionErrorFinding(region, plan.accountId, errors)];
      }
      const finishedMs = Date.now();
      return {
        findings,
        status: {
          region,
          status: regional.length === 0 && errors.length > 0
            ? "failed"
            : statusFor(regional.length, checksFailed),
          startedAt,
          finishedAt: new Date(finishedMs).toISOString(),
          durationMs: finishedMs - startedMs,
          checksRun: regional.length,
          checksFailed,
          findingCount: findings.length,
          opportunityCount: 0,
          potentialMonthlySaving: 0,
          errors,
        },
      };
    }
  );

  const globalOutcome = await globalPromise;
  return {
    findings: ensureUniqueFindingIds([
      ...globalOutcome.findings,
      ...regionalOutcomes.flatMap((o) => o.findings),
    ]),
    regionStatuses: regionalOutcomes.map((o) => o.status),
    global: globalOutcome.status,
  };
}

function regionErrorFinding(region: string, accountId: string, errors: CheckError[]): Finding {
  return {
    id: `region-error-${region}`,
    title: `Region scan failed: ${region}`,
    severity: "info",
    pillar: "cost",
    region,
    accountId,
    evidence: {
      summary: `Every regional check failed in ${region}; other regions were scanned normally. First error: ${errors[0]?.message ?? "unknown"}`,
      raw: { errors },
    },
    fixGuidance:
      "Confirm the region is enabled (opted in) for this account and that the scanner role's read-only permissions are not blocked there (e.g. by an SCP region deny). Remove the region from SIGHTLINE_REGIONS / request regions if it is intentionally disabled.",
    status: "open",
    checkId: "sightline.region",
  };
}

// ── Cost layer + ScanRun finalisation ─────────────────────────────────────

interface RunDraft {
  id: string;
  startedAt: string;
  mode: "live" | "fixture";
  credentialMode: CredentialMode;
  accountId: string;
  accountLabel?: string;
  connectionId?: string;
  homeRegion: string;
  regions: string[];
  regionSource: RegionSource;
  regionWarning?: string;
  concurrency: number;
  checkIds: string[];
  regionStatuses: RegionScanStatus[];
  global: GlobalScanStatus;
  /** Defaults to "account". */
  scope?: ScanScope;
  /** Org scans: per-account drafts (opportunity counts filled here). */
  accounts?: AccountDraft[];
  accountConcurrency?: number;
  organization?: OrganizationScanInfo;
}

type Attribution = BillingAttribution & {
  spendByAccount?: Map<string, number>;
  billingSource?: OrganizationScanInfo["billingSource"];
};

function sumSaving(opps: { economics: { estimatedMonthlySaving: number } }[]): number {
  return round2(opps.reduce((s, o) => s + o.economics.estimatedMonthlySaving, 0));
}

async function finalise(
  draft: RunDraft,
  findings: Finding[],
  opts: {
    credentials?: AwsCredentialProvider;
    forceFixtures: boolean;
    /** Org scans supply their own billing (payer LINKED_ACCOUNT + fallback). */
    billing?: (currency: string) => Promise<Attribution>;
    /** Live AI spend collection (Bedrock); fixtures are used when omitted in fixture mode. */
    aiSpend?: (currency: string) => Promise<AiSpendResult>;
  }
): Promise<ScanResult> {
  const currency = getSightlineCurrency();
  // LLM-only scans keep no AWS resource findings (no AWS checks ran; drops fixture ones).
  if (currentScanModule() === "llm") findings = [];
  const aiSpend = await computeAiSpend(draft, opts, currency);
  if (aiSpend) findings = [...findings, ...aiSpend.findings];
  const scope: ScanScope = draft.scope ?? "account";
  const isOrg = scope === "organization";
  // Cost Explorer is global: called once per scan, never per region.
  const attribution: Attribution = opts.billing
    ? await opts.billing(currency)
    : await fetchBillingAttribution({
        currency,
        credentials: opts.credentials,
        forceFixtures: opts.forceFixtures || draft.mode === "fixture",
      });
  const opportunities = rankByMonthlySaving([
    ...enrichCostOpportunities(findings, attribution, currency),
    ...(aiSpend?.opportunities ?? []),
    ...(await computeCommitments(draft, opts, currency)),
  ]);
  const open = opportunities.filter((o) => o.status === "open");

  // Single-account live scans attribute account spend to the scanned account;
  // fixture single-account data keeps today's shape (byAccount from opportunities).
  const spendByAccount =
    attribution.spendByAccount ??
    (draft.mode === "live" && attribution.monthlySpend !== undefined
      ? new Map([[draft.accountId, attribution.monthlySpend]])
      : undefined);
  const knownAccounts = isOrg
    ? (draft.accounts ?? []).map((a) => ({ accountId: a.accountId, accountName: a.accountName }))
    : draft.mode === "live"
      ? [{ accountId: draft.accountId }]
      : [];
  // Totals are labelled with the opportunities' own currency when they agree
  // (live list-price estimates are USD); Sightline never converts currencies.
  const oppCurrencies = new Set(opportunities.map((o) => o.economics.currency));
  const summaryCurrency = oppCurrencies.size === 1 ? [...oppCurrencies][0]! : currency;
  const costSummary = summariseOpportunities(opportunities, summaryCurrency, attribution.monthlySpend, {
    accounts: knownAccounts,
    spendByAccount,
  });

  const withOpps = (r: RegionScanStatus): RegionScanStatus => {
    const mine = open.filter(
      (o) =>
        o.resource.region === r.region &&
        (r.accountId === undefined || o.resource.accountId === r.accountId)
    );
    return { ...r, opportunityCount: mine.length, potentialMonthlySaving: sumSaving(mine) };
  };

  let accounts: AccountScanStatus[];
  let regionStatuses: RegionScanStatus[];
  let global: GlobalScanStatus;
  let status: ScanRun["status"];
  if (isOrg) {
    accounts = (draft.accounts ?? []).map((a) => {
      const mine = opportunities.filter((o) => o.resource.accountId === a.accountId);
      const spend = spendByAccount?.get(a.accountId);
      return {
        ...a,
        regionStatuses: a.regionStatuses.map(withOpps),
        counts: { ...a.counts, opportunities: mine.length },
        potentialMonthlySaving: sumSaving(mine.filter((o) => o.status === "open")),
        ...(spend !== undefined ? { monthlySpend: round2(spend) } : {}),
      };
    });
    regionStatuses = accounts.flatMap((a) => a.regionStatuses);
    global = aggregateGlobal(accounts.filter((a) => a.global.checksRun > 0).map((a) => a.global));
    status = organizationStatus(accounts);
  } else {
    regionStatuses = draft.regionStatuses.map(withOpps);
    global = draft.global;
    status = overallStatus(regionStatuses, global);
    const spend = spendByAccount?.get(draft.accountId);
    const counts = regionCounts(regionStatuses);
    accounts = [
      {
        accountId: draft.accountId,
        status: status === "running" ? "partial" : status,
        startedAt: draft.startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - Date.parse(draft.startedAt),
        regions: draft.regions,
        regionSource: draft.regionSource,
        ...(draft.regionWarning ? { regionWarning: draft.regionWarning } : {}),
        regionStatuses,
        global,
        counts: { findings: findings.length, opportunities: opportunities.length, ...counts },
        potentialMonthlySaving: costSummary.potentialMonthlySaving,
        ...(spend !== undefined ? { monthlySpend: round2(spend) } : {}),
        errors: [],
      },
    ];
  }

  const finishedAt = new Date().toISOString();
  const scanRun: ScanRun = {
    id: draft.id,
    startedAt: draft.startedAt,
    finishedAt,
    status,
    mode: draft.mode,
    credentialMode: draft.credentialMode,
    accountId: draft.accountId,
    accountLabel: draft.accountLabel,
    connectionId: draft.connectionId,
    homeRegion: draft.homeRegion,
    regions: draft.regions,
    regionSource: draft.regionSource,
    ...(draft.regionWarning ? { regionWarning: draft.regionWarning } : {}),
    concurrency: draft.concurrency,
    checkIds: draft.checkIds,
    regionStatuses,
    global,
    counts: {
      findings: findings.length,
      opportunities: opportunities.length,
      ...regionCounts(regionStatuses),
      accountsSucceeded: accounts.filter((a) => a.status === "succeeded").length,
      accountsPartial: accounts.filter((a) => a.status === "partial").length,
      accountsFailed: accounts.filter((a) => a.status === "failed").length,
    },
    scope,
    accounts,
    ...(draft.accountConcurrency !== undefined ? { accountConcurrency: draft.accountConcurrency } : {}),
    ...(draft.organization
      ? {
          organization: {
            ...draft.organization,
            ...(attribution.billingSource ? { billingSource: attribution.billingSource } : {}),
          },
        }
      : {}),
  };

  return {
    findings,
    opportunities,
    costSummary,
    billingWarning: attribution.warning,
    scannedAt: finishedAt,
    region: draft.homeRegion,
    regions: draft.regions,
    accountId: draft.accountId,
    mode: draft.mode,
    credentialMode: draft.credentialMode,
    checkIds: draft.checkIds,
    connectionId: draft.connectionId,
    accountLabel: draft.accountLabel,
    scope,
    accounts: accounts.map((a) => ({
      accountId: a.accountId,
      ...(a.accountName ? { accountName: a.accountName } : {}),
    })),
    scanRun,
    ...(aiSpend ? { aiSpend } : {}),
  };
}

function aiSpendDisabled(): boolean {
  const v = (process.env.SIGHTLINE_AI_SOURCES ?? "").trim().toLowerCase();
  return v === "off" || v === "none";
}

/** AI spend never fails a scan: errors become info findings inside the result. */
async function computeAiSpend(
  draft: RunDraft,
  opts: { credentials?: AwsCredentialProvider; forceFixtures: boolean; aiSpend?: (currency: string) => Promise<AiSpendResult> },
  currency: string
): Promise<AiSpendResult | undefined> {
  if (aiSpendDisabled() || currentScanModule() === "aws") return undefined;
  const scope = draft.scope ?? "account";
  try {
    if (draft.mode === "fixture" || opts.forceFixtures) {
      const accounts =
        scope === "organization"
          ? (draft.accounts ?? []).filter((a) => a.status !== "failed").map((a) => ({ accountId: a.accountId, accountName: a.accountName }))
          : [{ accountId: draft.accountId }];
      return fixtureAiSpend({ scope, accounts, payerAccountId: draft.accountId, currency });
    }
    if (opts.aiSpend) return await opts.aiSpend(currency);
    return await collectAiSpend({
      targets: [{ accountId: draft.accountId, regions: draft.regions, credentials: opts.credentials }],
      billingCredentials: opts.credentials,
      scope: "account",
      currency,
    });
  } catch (err) {
    console.error("[sightline] AI spend collection failed:", err instanceof Error ? err.message : err);
    return undefined;
  }
}

/**
 * RI / Savings Plans purchase recommendations (recommend only) for live AWS
 * scans. Cached for 6h (Cost Explorer bills per request); never fails a scan.
 * Opt out with SIGHTLINE_COMMITMENTS=off. Skipped when Sightline reports in a
 * currency other than the one Cost Explorer returns, rather than mixing them.
 */
async function computeCommitments(draft: RunDraft, opts: { credentials?: AwsCredentialProvider; forceFixtures: boolean }, currency: string): Promise<CostOpportunity[]> {
  const v = (process.env.SIGHTLINE_COMMITMENTS ?? "").trim().toLowerCase();
  if (v === "off" || v === "none" || draft.mode !== "live" || opts.forceFixtures || currentScanModule() === "llm") return [];
  try {
    const r = await getCachedCommitments({ term: "ONE_YEAR", payment: "NO_UPFRONT", credentials: opts.credentials });
    return r.opportunities.filter((o) => o.economics.currency === currency);
  } catch (err) {
    console.error("[sightline] commitment recommendations failed:", err instanceof Error ? err.name : "error");
    return [];
  }
}

const GLOBAL_CHECK_IDS = new Set([
  ...CHECKS.filter((c) => c.scope === "global").map((c) => c.id),
  "sightline.fixture-notice",
]);

/** Fixture findings for the requested regions (global findings always kept). */
export function fixtureFindingsForRegions(regions: string[]): Finding[] {
  const wanted = new Set(regions);
  return FIXTURE_FINDINGS.filter(
    (f) =>
      GLOBAL_CHECK_IDS.has(f.checkId) ||
      f.region === GLOBAL_REGION ||
      wanted.has(f.region)
  );
}

function fixtureStatuses(
  regions: string[],
  findings: Finding[],
  globalChecks: number
): { regionStatuses: RegionScanStatus[]; global: GlobalScanStatus } {
  const now = new Date().toISOString();
  const isGlobal = (f: Finding) =>
    GLOBAL_CHECK_IDS.has(f.checkId) || f.region === GLOBAL_REGION;
  return {
    regionStatuses: regions.map((region) => ({
      region,
      status: "succeeded",
      startedAt: now,
      finishedAt: now,
      durationMs: 0,
      checksRun: 0,
      checksFailed: 0,
      findingCount: findings.filter((f) => !isGlobal(f) && f.region === region).length,
      opportunityCount: 0,
      potentialMonthlySaving: 0,
      errors: [],
    })),
    global: {
      status: "succeeded",
      checksRun: globalChecks,
      checksFailed: 0,
      findingCount: findings.filter(isGlobal).length,
      errors: [],
    },
  };
}

// ── Organizations ──

interface OrgSettings {
  memberRoleName: string;
  explicit?: string[];
  include?: string[];
  exclude?: string[];
  ouIds?: string[];
  externalId?: string;
  roleArn?: string;
}

function orgSettings(options: RunScanOptions, conn?: ConnectionConfig): OrgSettings {
  const org = conn && connectionKind(conn) === "organization" ? conn.organization : undefined;
  const memberRoleName =
    options.memberRoleName?.trim() ||
    org?.memberRoleName ||
    process.env.SIGHTLINE_MEMBER_ROLE_NAME?.trim() ||
    DEFAULT_MEMBER_ROLE_NAME;
  if (!isValidRoleName(memberRoleName)) {
    throw new InvalidAccountError([memberRoleName], `Invalid member role name: ${memberRoleName}`);
  }
  const exclude = [
    ...new Set([...(parseAccountList(options.excludeAccounts) ?? []), ...(org?.excludeAccounts ?? [])]),
  ];
  return {
    memberRoleName,
    explicit: parseAccountList(options.accounts),
    include: parseAccountList(options.includeAccounts) ?? org?.includeAccounts,
    exclude: exclude.length ? exclude : undefined,
    ouIds: parseOuList(options.ouIds) ?? org?.ouIds,
    externalId: options.externalId ?? conn?.externalId,
    roleArn: options.roleArn ?? conn?.roleArn,
  };
}

interface OrgRunContext {
  runId: string;
  startedAt: string;
  credentialMode: CredentialMode;
  homeRegion: string;
  selected: Check[];
  checkIds: string[];
  regionConcurrency: number;
  connectionId?: string;
  accountLabel?: string;
  settings: OrgSettings;
}

function orgInfo(
  s: OrgSettings,
  extra: {
    accountSource: AccountSource;
    discovered: number;
    selected: number;
    info?: OrganizationInfo;
    warning?: string;
  }
): OrganizationScanInfo {
  return {
    ...(extra.info?.organizationId ? { organizationId: extra.info.organizationId } : {}),
    ...(extra.info?.managementAccountId
      ? { managementAccountId: extra.info.managementAccountId }
      : {}),
    memberRoleName: s.memberRoleName,
    accountSource: extra.accountSource,
    discoveredAccounts: extra.discovered,
    selectedAccounts: extra.selected,
    ...(s.include ? { includeAccounts: s.include } : {}),
    ...(s.exclude ? { excludeAccounts: s.exclude } : {}),
    ...(s.ouIds ? { ouIds: s.ouIds } : {}),
    ...(extra.warning ? { warning: extra.warning } : {}),
  };
}

function unionRegions(accounts: AccountDraft[], fallback: string[]): string[] {
  const out: string[] = [];
  for (const r of accounts.flatMap((a) => a.regions)) if (!out.includes(r)) out.push(r);
  return out.length ? out : fallback;
}

/** Org demo: three member accounts (one failing AssumeRole) across two regions. */
async function orgFixtureResult(
  options: RunScanOptions,
  ctx: OrgRunContext,
  extra: Finding[] = []
): Promise<ScanResult> {
  const s = ctx.settings;
  const sel = fixtureRegionSelection({
    regions: options.regions,
    region: options.region,
    env: process.env.SIGHTLINE_REGIONS,
  });
  const regions = sel.source === "fixture" ? [...ORG_FIXTURE.regions] : sel.regions;
  const discovered = ORG_FIXTURE.accounts.map(({ accountId, accountName }) => ({ accountId, accountName }));
  const selection = selectAccounts({ discovered, explicit: s.explicit, include: s.include, exclude: s.exclude });
  const failing = new Map(ORG_FIXTURE.accounts.map((a) => [a.accountId, a.assumeRoleError]));
  const notFound = new Set(selection.notFound);
  const globalCount = ctx.selected.filter((c) => c.scope === "global").length;
  const accConc = resolveAccountConcurrency(options.accountConcurrency);

  const outcome = await executeOrgScanPlan({
    accounts: [...selection.accounts, ...selection.notFound.map((accountId) => ({ accountId }))],
    accountConcurrency: accConc,
    regionConcurrency: perAccountRegionConcurrency(ctx.regionConcurrency, accConc),
    homeRegion: ctx.homeRegion,
    checks: ctx.selected,
    credentialMode: ctx.credentialMode,
    roleArnFor: (a) => memberRoleArn(a.accountId, s.memberRoleName),
    assumeAccount: async (a) => {
      if (notFound.has(a.accountId)) throw new Error(NOT_IN_ORG);
      const err = failing.get(a.accountId);
      if (err) throw new Error(err);
      return { roleArn: memberRoleArn(a.accountId, s.memberRoleName) };
    },
    resolveRegions: async () => ({
      regions,
      source: sel.source === "fixture" ? "fixture" : sel.source,
    }),
    executePlan: async (plan) => {
      const findings = orgFixtureFindingsFor(plan.accountId, plan.regions, GLOBAL_CHECK_IDS);
      return { findings, ...fixtureStatuses(plan.regions, findings, globalCount) };
    },
  });

  const notice: Finding = {
    id: "org-fixture-notice",
    title: "No live AWS Organizations session — showing organization fixture",
    severity: "info",
    pillar: "cost",
    region: GLOBAL_REGION,
    accountId: ORG_FIXTURE.managementAccountId,
    accountName: ORG_FIXTURE.managementAccountName,
    evidence: `AWS credentials for the organization role were not available, so Sightline showed demo data for 3 member accounts (${ORG_FIXTURE.regions.join(", ")}); acme-sandbox demonstrates a failed AssumeRole.`,
    fixGuidance:
      "Connect an organization (management or delegated-admin role + member role name) on /connect, deploy the member role to member accounts (CloudFormation StackSet), then re-run the scan.",
    status: "open",
    checkId: "sightline.fixture-notice",
  };
  const findings = [...extra, notice, ...outcome.findings];
  const scannedIds = outcome.accounts.map((a) => a.accountId);

  return finalise(
    {
      id: ctx.runId,
      startedAt: ctx.startedAt,
      mode: "fixture",
      credentialMode: ctx.credentialMode,
      accountId: ORG_FIXTURE.managementAccountId,
      accountLabel: ctx.accountLabel,
      connectionId: ctx.connectionId,
      homeRegion: ctx.homeRegion,
      regions,
      regionSource: sel.source === "fixture" ? "fixture" : sel.source,
      concurrency: ctx.regionConcurrency,
      checkIds: ctx.checkIds,
      regionStatuses: [],
      global: { status: "succeeded", checksRun: 0, checksFailed: 0, findingCount: 0, errors: [] },
      scope: "organization",
      accounts: outcome.accounts,
      accountConcurrency: accConc,
      organization: orgInfo(s, {
        accountSource: s.explicit ? "request" : "fixture",
        discovered: discovered.length,
        selected: selection.accounts.length,
        info: {
          organizationId: ORG_FIXTURE.organizationId,
          managementAccountId: ORG_FIXTURE.managementAccountId,
        },
        warning: selection.notFound.length
          ? `Not ACTIVE accounts of the organization: ${selection.notFound.join(", ")}`
          : undefined,
      }),
    },
    findings,
    {
      forceFixtures: true,
      billing: (currency) =>
        fetchOrgBillingAttribution({
          currency,
          accountIds: scannedIds,
          memberCredentials: new Map(),
          forceFixtures: true,
          fixtureSpendByAccount: FIXTURE_ORG_SPEND_BY_ACCOUNT,
        }),
    }
  );
}

const NOT_IN_ORG =
  "Account is not an ACTIVE account of the organization (organizations:ListAccounts); it was not scanned.";

/**
 * Live org scan: org session (management / delegated admin) → ListAccounts →
 * per-account chained AssumeRole → existing multi-region plan per account.
 */
async function runOrganizationScan(
  options: RunScanOptions,
  ctx: OrgRunContext
): Promise<ScanResult> {
  const s = ctx.settings;
  if (options.forceFixtures) return orgFixtureResult(options, ctx);

  const redact = (m: string) => redactSecret(m, s.externalId);
  let baseCredentials: AwsCredentialProvider | undefined;
  let payerAccountId: string | undefined;
  let homeRegion = ctx.homeRegion;

  if (s.roleArn && s.externalId) {
    try {
      const assumed = await assumeCustomerRole({
        roleArn: s.roleArn,
        externalId: s.externalId,
        region: homeRegion,
      });
      baseCredentials = assumed.credentials;
      payerAccountId = assumed.accountId;
      homeRegion = assumed.region;
    } catch (err) {
      return orgFixtureResult(options, ctx, [
        {
          id: "saas-assume-role-failed",
          title: "Organization AssumeRole failed — showing organization fixture",
          severity: "info",
          pillar: "security",
          region: homeRegion,
          accountId: "000000000000",
          evidence: redact(`sts:AssumeRole failed for org role ${s.roleArn}: ${errorMessage(err)}`),
          fixGuidance:
            "Verify the management / delegated-admin role trust policy (ExternalId + Sightline scanner principal), that Sightline credentials can call sts:AssumeRole, and that Role ARN / External ID are correct.",
          status: "open",
          checkId: "sightline.saas-connect",
        },
      ]);
    }
  } else {
    // In-account org scan: ambient credentials are the org session.
    payerAccountId = await resolveAccountId(homeRegion, undefined);
    if (!payerAccountId) return orgFixtureResult(options, ctx);
  }

  const org = organizationsClient(baseCredentials);
  let info: OrganizationInfo | undefined;
  try {
    info = await describeOrganization(org);
  } catch {
    // Optional metadata; ListAccounts below is the real permission check.
  }
  let discovered: OrgAccount[] | undefined;
  let discoveryError: string | undefined;
  try {
    discovered = s.ouIds?.length
      ? await listActiveAccountsInOus(org, s.ouIds)
      : await listActiveAccounts(org);
  } catch (err) {
    discoveryError = redact(
      `Account discovery failed (${s.ouIds?.length ? "organizations:ListAccountsForParent / ListChildren" : "organizations:ListAccounts"}): ${errorMessage(err)}`
    );
  }

  const selection = selectAccounts({
    discovered,
    explicit: s.explicit,
    include: s.include,
    exclude: s.exclude,
  });
  const accConc = resolveAccountConcurrency(options.accountConcurrency);
  const regionConc = perAccountRegionConcurrency(ctx.regionConcurrency, accConc);
  const partition = arnPartition(s.roleArn);
  const envRegions = process.env.SIGHTLINE_REGIONS;
  const explicitRegions = explicitRegionSelection({
    regions: options.regions,
    region: options.region,
    env: envRegions,
  });

  const warnings = [
    discoveryError && s.explicit ? `${discoveryError}; scanning the requested accounts as given.` : discoveryError,
    selection.notFound.length
      ? `Not ACTIVE accounts of the organization: ${selection.notFound.join(", ")}`
      : undefined,
  ].filter(Boolean);

  const discoveryFailedFinding: Finding[] =
    discoveryError && !s.explicit
      ? [
          {
            id: "org-discovery-error",
            title: "Organization account discovery failed",
            severity: "info",
            pillar: "cost",
            region: GLOBAL_REGION,
            accountId: payerAccountId ?? "000000000000",
            evidence: discoveryError,
            fixGuidance:
              "Grant the org role organizations:ListAccounts and organizations:DescribeOrganization (plus ListAccountsForParent / ListChildren for OU filters), or pass explicit `accounts` in the scan request.",
            status: "open",
            checkId: "sightline.organization",
          },
        ]
      : [];

  const notFound = new Set(selection.notFound);
  const outcome = await executeOrgScanPlan({
    accounts: [...selection.accounts, ...selection.notFound.map((accountId) => ({ accountId }))],
    accountConcurrency: accConc,
    regionConcurrency: regionConc,
    homeRegion,
    checks: ctx.selected,
    credentialMode: ctx.credentialMode,
    redact,
    roleArnFor: (a: OrgAccountRef) => memberRoleArn(a.accountId, s.memberRoleName, partition),
    assumeAccount: async (a) => {
      if (notFound.has(a.accountId)) throw new Error(NOT_IN_ORG);
      const roleArn = memberRoleArn(a.accountId, s.memberRoleName, partition);
      const assumed = await assumeMemberRole({
        roleArn,
        externalId: s.externalId,
        sourceCredentials: baseCredentials,
        region: homeRegion,
      });
      return { credentials: assumed.credentials, roleArn };
    },
    resolveRegions: (_a, credentials) =>
      resolveScanRegions({
        regions: options.regions,
        region: options.region,
        env: envRegions,
        homeRegion,
        credentials,
      }),
    executePlan: executeScanPlan,
  });

  const accountIds = outcome.accounts.map((a) => a.accountId);
  return finalise(
    {
      id: ctx.runId,
      startedAt: ctx.startedAt,
      mode: "live",
      credentialMode: ctx.credentialMode,
      accountId: payerAccountId ?? "000000000000",
      accountLabel: ctx.accountLabel,
      connectionId: ctx.connectionId,
      homeRegion,
      regions: unionRegions(outcome.accounts, explicitRegions === "discover" ? [homeRegion] : explicitRegions.regions),
      regionSource: explicitRegions === "discover" ? "discovered" : explicitRegions.source,
      concurrency: regionConc,
      checkIds: ctx.checkIds,
      regionStatuses: [],
      global: { status: "succeeded", checksRun: 0, checksFailed: 0, findingCount: 0, errors: [] },
      scope: "organization",
      accounts: outcome.accounts,
      accountConcurrency: accConc,
      organization: orgInfo(s, {
        accountSource: s.explicit ? "request" : "discovered",
        discovered: discovered?.length ?? 0,
        selected: selection.accounts.length,
        info,
        warning: warnings.length ? warnings.join(" ") : undefined,
      }),
    },
    [...discoveryFailedFinding, ...outcome.findings],
    {
      forceFixtures: false,
      billing: async (currency) =>
        accountIds.length === 0
          ? {
              ...fixtureAttribution(currency),
              monthlySpend: undefined,
              spendByAccount: new Map<string, number>(),
              billingSource: "fixture" as const,
            }
          : fetchOrgBillingAttribution({
              currency,
              accountIds,
              payerCredentials: baseCredentials,
              payerAccountId,
              memberCredentials: outcome.memberCredentials,
            }),
      aiSpend: (currency) =>
        collectAiSpend({
          targets: outcome.accounts
            .filter((a) => a.status !== "failed" && outcome.memberCredentials.has(a.accountId))
            .map((a) => ({
              accountId: a.accountId,
              accountName: a.accountName,
              regions: a.regions,
              credentials: outcome.memberCredentials.get(a.accountId),
            })),
          billingCredentials: baseCredentials,
          scope: "organization",
          currency,
        }),
    }
  );
}

// ── Public entry point ────────────────────────────────────────────────────

export async function runScan(options: RunScanOptions = {}): Promise<ScanResult> {
  // Prices: load the latest synced book (if another replica synced), then pin it
  // for the whole scan so every saving uses one price version, recorded on the result.
  await refreshActivePriceBook(getPlatformStore());
  return withPinnedPrices(async (pricing) => ({ ...(await runScanModule(options)), pricing }));
}

async function runScanModule(options: RunScanOptions): Promise<ScanResult> {
  const mod: ScanModule = options.module === "aws" || options.module === "llm" ? options.module : "all";
  if (mod === "all") return runScanInner(options);
  const scoped: RunScanOptions =
    mod === "llm"
      ? // No AWS checks at all (empty selection), and AI spend is collected for one account.
        { ...options, checkIds: [NO_CHECKS], scope: "account" }
      : options;
  const result = await scanModuleContext.run(mod, () => runScanInner(scoped));
  return { ...result, module: mod, scanRun: { ...result.scanRun, module: mod } };
}

/** checkIds sentinel that matches no check. */
const NO_CHECKS = "__sightline.none__";

async function runScanInner(options: RunScanOptions): Promise<ScanResult> {
  const startedAt = new Date().toISOString();
  const runId = options.runId ?? randomUUID();
  const envRegions = process.env.SIGHTLINE_REGIONS;
  // Validate region input up front (throws InvalidRegionError on typos).
  explicitRegionSelection({ regions: options.regions, region: options.region, env: envRegions });

  const credentialMode = await resolveMode(options);
  let homeRegion =
    options.region?.trim() ||
    process.env.AWS_REGION ||
    process.env.AWS_DEFAULT_REGION ||
    "us-east-1";

  const selected: Check[] = options.checkIds?.length
    ? CHECKS.filter((c) => options.checkIds!.includes(c.id))
    : CHECKS;
  const checkIds = selected.map((c) => c.id);
  const concurrency = regionConcurrency(options.concurrency);

  let credentials: AwsCredentialProvider | undefined;
  let accountId: string | undefined;
  let connectionId = options.connectionId;
  let accountLabel = options.accountLabel;

  // Org scope: explicit request, or the connection is an org connection.
  const connection =
    credentialMode === "saas-assume-role"
      ? ((options.connectionId ? await getConnection(options.connectionId) : undefined) ??
        (await getActiveConnection()))
      : undefined;
  const scope: ScanScope =
    options.scope ??
    (connection && connectionKind(connection) === "organization" && !options.roleArn
      ? "organization"
      : "account");
  if (scope === "organization") {
    const conn = options.roleArn ? undefined : connection;
    return runOrganizationScan(options, {
      runId,
      startedAt,
      credentialMode,
      homeRegion: options.region?.trim() || conn?.region || homeRegion,
      selected,
      checkIds,
      regionConcurrency: concurrency,
      connectionId: connectionId ?? conn?.id,
      accountLabel: accountLabel ?? conn?.accountLabel,
      settings: orgSettings(options, conn),
    });
  }

  const fixtureResult = (extra: Finding[] = []) => {
    const sel = fixtureRegionSelection({
      regions: options.regions,
      region: options.region,
      env: envRegions,
    });
    const findings = [...extra, ...fixtureFindingsForRegions(sel.regions)];
    const statuses = fixtureStatuses(
      sel.regions,
      findings,
      selected.filter((c) => c.scope === "global").length
    );
    return finalise(
      {
        id: runId,
        startedAt,
        mode: "fixture",
        credentialMode,
        accountId: "123456789012", // same account as the fixture resources
        accountLabel,
        connectionId,
        homeRegion,
        regions: sel.regions,
        regionSource: sel.source === "request" || sel.source === "env" ? sel.source : "fixture",
        concurrency,
        checkIds,
        ...statuses,
      },
      findings,
      { forceFixtures: true }
    );
  };

  if (options.forceFixtures) return fixtureResult();

  if (credentialMode === "saas-assume-role") {
    const active = connection;

    const roleArn = options.roleArn ?? active?.roleArn;
    const externalId = options.externalId ?? active?.externalId;
    homeRegion = options.region?.trim() || active?.region || homeRegion;
    connectionId = connectionId ?? active?.id;
    accountLabel = accountLabel ?? active?.accountLabel;

    if (roleArn && externalId) {
      try {
        const assumed = await assumeCustomerRole({ roleArn, externalId, region: homeRegion });
        credentials = assumed.credentials;
        accountId = assumed.accountId;
        homeRegion = assumed.region;
      } catch (err) {
        const failure: Finding = {
          id: "saas-assume-role-failed",
          title: "SaaS AssumeRole failed — showing fixtures",
          severity: "info",
          pillar: "security",
          region: homeRegion,
          accountId: "000000000000",
          evidence: redactSecret(
            `sts:AssumeRole failed for role ${roleArn}: ${errorMessage(err)}`,
            externalId
          ),
          fixGuidance:
            "Verify the customer role trust policy (ExternalId + Sightline scanner principal), that local credentials can call sts:AssumeRole, and that Role ARN / External ID are correct.",
          status: "open",
          checkId: "sightline.saas-connect",
        };
        return fixtureResult([failure]);
      }
    }
  }

  // Live only when STS answers in the home region (ambient or assumed creds).
  if (!accountId) {
    accountId = await resolveAccountId(homeRegion, credentials);
    if (!accountId) return fixtureResult();
  }

  const resolved = await resolveScanRegions({
    regions: options.regions,
    region: options.region,
    env: envRegions,
    homeRegion,
    credentials,
  });

  const outcome = await executeScanPlan({
    accountId,
    homeRegion,
    regions: resolved.regions,
    checks: selected,
    concurrency,
    credentialMode,
    credentials,
  });

  return finalise(
    {
      id: runId,
      startedAt,
      mode: "live",
      credentialMode,
      accountId,
      accountLabel,
      connectionId,
      homeRegion,
      regions: resolved.regions,
      regionSource: resolved.source,
      regionWarning: resolved.warning,
      concurrency,
      checkIds,
      regionStatuses: outcome.regionStatuses,
      global: outcome.global,
    },
    outcome.findings,
    { credentials, forceFixtures: false }
  );
}

export { CHECKS, overallStatus };
export type { Finding, ScanResult, Check, ScanContext, CredentialMode };
