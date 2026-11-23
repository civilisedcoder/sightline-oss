/**
 * Organizations / multi-account orchestration (pure; AWS calls are injected).
 *
 * For each selected member account, with bounded account concurrency:
 *   1. assume the member role (chained from the org session),
 *   2. resolve that account's regions,
 *   3. run the existing multi-region plan (global checks once per account).
 * A failing account (AssumeRole denied, not in the org, unexpected error)
 * never fails the scan: it is recorded as a failed AccountScanStatus and an
 * `account-error-<acct>` info finding.
 */

import { GLOBAL_REGION } from "./aws-client";
import { mapWithConcurrency } from "./concurrency";
import { overallStatus, regionCounts } from "./scan-status";
import type { ResolvedRegions } from "./regions";
import type {
  AccountScanStatus,
  AwsCredentialProvider,
  Check,
  CheckError,
  CredentialMode,
  Finding,
  GlobalScanStatus,
  RegionScanStatus,
} from "./types";

export const DEFAULT_ACCOUNT_CONCURRENCY = 3;
export const MAX_ACCOUNT_CONCURRENCY = 10;
/**
 * Upper bound on account × region scans in flight. Per-account region
 * concurrency is reduced so accountConcurrency × regionConcurrency ≤ this.
 */
export const MAX_PARALLEL_REGION_SCANS = 12;

export function accountConcurrency(input?: number): number {
  const raw =
    input ??
    (process.env.SIGHTLINE_ACCOUNT_CONCURRENCY
      ? Number.parseInt(process.env.SIGHTLINE_ACCOUNT_CONCURRENCY, 10)
      : DEFAULT_ACCOUNT_CONCURRENCY);
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_ACCOUNT_CONCURRENCY;
  return Math.min(Math.floor(raw), MAX_ACCOUNT_CONCURRENCY);
}

/** Region concurrency inside each account so total parallelism stays bounded. */
export function perAccountRegionConcurrency(regionConc: number, accountConc: number): number {
  return Math.max(
    1,
    Math.min(regionConc, Math.floor(MAX_PARALLEL_REGION_SCANS / Math.max(1, accountConc)))
  );
}

export interface OrgAccountRef {
  accountId: string;
  accountName?: string;
}

/** Plan executed per account (same shape as runner.executeScanPlan). */
export interface AccountPlan {
  accountId: string;
  homeRegion: string;
  regions: string[];
  checks: Check[];
  concurrency: number;
  credentialMode: CredentialMode;
  credentials?: AwsCredentialProvider;
}

export interface AccountPlanOutcome {
  findings: Finding[];
  regionStatuses: RegionScanStatus[];
  global: GlobalScanStatus;
}

export interface OrgScanPlan {
  accounts: OrgAccountRef[];
  accountConcurrency: number;
  /** Region concurrency inside each account (see perAccountRegionConcurrency). */
  regionConcurrency: number;
  homeRegion: string;
  checks: Check[];
  credentialMode: CredentialMode;
  /** Chained AssumeRole into the member account; throw to fail the account. */
  assumeAccount: (
    account: OrgAccountRef
  ) => Promise<{ credentials?: AwsCredentialProvider; roleArn?: string }>;
  resolveRegions: (
    account: OrgAccountRef,
    credentials?: AwsCredentialProvider
  ) => Promise<ResolvedRegions>;
  executePlan: (plan: AccountPlan) => Promise<AccountPlanOutcome>;
  /** Scrub secrets (External ID) from error messages. */
  redact?: (message: string) => string;
  /** Role ARN to report for an account even when AssumeRole fails. */
  roleArnFor?: (account: OrgAccountRef) => string | undefined;
}

/** AccountScanStatus before cost enrichment (opportunity counts filled by finalise). */
export type AccountDraft = AccountScanStatus;

export interface OrgPlanOutcome {
  findings: Finding[];
  accounts: AccountDraft[];
  /** Member sessions that succeeded (for per-account Cost Explorer fallback). */
  memberCredentials: Map<string, AwsCredentialProvider>;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Org scans suffix every finding id with the account id so ids stay unique and stable. */
export function scopeFindingToAccount(f: Finding, account: OrgAccountRef): Finding {
  const id = f.id.endsWith(account.accountId) ? f.id : `${f.id}-${account.accountId}`;
  return {
    ...f,
    id,
    accountId: account.accountId,
    ...(account.accountName ? { accountName: account.accountName } : {}),
  };
}

export function accountErrorFinding(
  account: OrgAccountRef,
  message: string,
  roleArn?: string
): Finding {
  const label = account.accountName ? `${account.accountName} (${account.accountId})` : account.accountId;
  return {
    id: `account-error-${account.accountId}`,
    title: `Account scan failed: ${label}`,
    severity: "info",
    pillar: "cost",
    region: GLOBAL_REGION,
    accountId: account.accountId,
    ...(account.accountName ? { accountName: account.accountName } : {}),
    ...(roleArn ? { resourceArn: roleArn, resourceType: "AWS::IAM::Role" } : {}),
    evidence: {
      summary: `Account ${label} could not be scanned; other accounts were scanned normally. ${message}`,
      raw: { accountId: account.accountId, roleArn, error: message },
    },
    fixGuidance:
      "Deploy the Sightline member role (deploy/in-account/cloudformation/sightline-member-role.yaml, e.g. via a CloudFormation StackSet) in this account with a trust policy for the org scanner role and the same External ID, or exclude the account from the org connection.",
    status: "open",
    checkId: "sightline.account",
  };
}

function emptyGlobal(): GlobalScanStatus {
  return { status: "failed", checksRun: 0, checksFailed: 0, findingCount: 0, errors: [] };
}

export function failedAccountDraft(
  account: OrgAccountRef,
  startedMs: number,
  errors: CheckError[],
  roleArn?: string
): AccountDraft {
  const finishedMs = Date.now();
  return {
    accountId: account.accountId,
    ...(account.accountName ? { accountName: account.accountName } : {}),
    status: "failed",
    ...(roleArn ? { roleArn } : {}),
    startedAt: new Date(startedMs).toISOString(),
    finishedAt: new Date(finishedMs).toISOString(),
    durationMs: finishedMs - startedMs,
    regions: [],
    regionStatuses: [],
    global: emptyGlobal(),
    counts: { findings: 1, opportunities: 0, regionsSucceeded: 0, regionsPartial: 0, regionsFailed: 0 },
    potentialMonthlySaving: 0,
    errors,
  };
}

/** Run every selected account; never rejects because one account failed. */
export async function executeOrgScanPlan(plan: OrgScanPlan): Promise<OrgPlanOutcome> {
  const redact = plan.redact ?? ((m: string) => m);
  const memberCredentials = new Map<string, AwsCredentialProvider>();

  const outcomes = await mapWithConcurrency(
    plan.accounts,
    plan.accountConcurrency,
    async (account): Promise<{ findings: Finding[]; status: AccountDraft }> => {
      const startedMs = Date.now();
      let roleArn = plan.roleArnFor?.(account);
      let credentials: AwsCredentialProvider | undefined;
      try {
        const assumed = await plan.assumeAccount(account);
        credentials = assumed.credentials;
        roleArn = assumed.roleArn ?? roleArn;
      } catch (err) {
        const message = redact(`sts:AssumeRole failed: ${errorMessage(err)}`);
        return {
          findings: [accountErrorFinding(account, message, roleArn)],
          status: failedAccountDraft(account, startedMs, [{ checkId: "sightline.account", message }], roleArn),
        };
      }
      if (credentials) memberCredentials.set(account.accountId, credentials);

      try {
        const resolved = await plan.resolveRegions(account, credentials);
        const outcome = await plan.executePlan({
          accountId: account.accountId,
          homeRegion: plan.homeRegion,
          regions: resolved.regions,
          checks: plan.checks,
          concurrency: plan.regionConcurrency,
          credentialMode: plan.credentialMode,
          credentials,
        });
        const findings = outcome.findings.map((f) => scopeFindingToAccount(f, account));
        const regionStatuses = outcome.regionStatuses.map((r) => ({
          ...r,
          accountId: account.accountId,
          errors: r.errors.map((e) => ({ ...e, message: redact(e.message) })),
        }));
        const global = {
          ...outcome.global,
          errors: outcome.global.errors.map((e) => ({ ...e, message: redact(e.message) })),
        };
        const finishedMs = Date.now();
        const runStatus = overallStatus(regionStatuses, global);
        return {
          findings,
          status: {
            accountId: account.accountId,
            ...(account.accountName ? { accountName: account.accountName } : {}),
            status: runStatus === "running" ? "partial" : runStatus,
            ...(roleArn ? { roleArn } : {}),
            startedAt: new Date(startedMs).toISOString(),
            finishedAt: new Date(finishedMs).toISOString(),
            durationMs: finishedMs - startedMs,
            regions: resolved.regions,
            regionSource: resolved.source,
            ...(resolved.warning ? { regionWarning: redact(resolved.warning) } : {}),
            regionStatuses,
            global,
            counts: { findings: findings.length, opportunities: 0, ...regionCounts(regionStatuses) },
            potentialMonthlySaving: 0,
            errors: [],
          },
        };
      } catch (err) {
        // Unexpected orchestration error: fail this account only.
        const message = redact(errorMessage(err));
        return {
          findings: [accountErrorFinding(account, message, roleArn)],
          status: failedAccountDraft(account, startedMs, [{ checkId: "sightline.account", message }], roleArn),
        };
      }
    }
  );

  return {
    findings: outcomes.flatMap((o) => o.findings),
    accounts: outcomes.map((o) => o.status),
    memberCredentials,
  };
}
