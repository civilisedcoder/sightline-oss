/**
 * Read-only Cost Explorer helpers for attributing monthly cost by RESOURCE_ID / SERVICE.
 * Never writes. Falls back to fixture estimates on AccessDenied / unavailable CE.
 */

import {
  CostExplorerClient,
  GetCostAndUsageCommand,
  GetCostAndUsageWithResourcesCommand,
  type GetCostAndUsageCommandOutput,
  type GetCostAndUsageWithResourcesCommandOutput,
} from "@aws-sdk/client-cost-explorer";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { isAccessDenied } from "@/lib/scan-engine/aws-client";
import {
  FIXTURE_MONTHLY_SPEND,
  FIXTURE_RESOURCE_MONTHLY,
  FIXTURE_UNIT_COSTS,
  type FixtureCostKey,
} from "./fixture-costs";
import { awsConfig } from "@/lib/aws/endpoint";

export const COST_EXPLORER_ACTIONS = [
  "ce:GetCostAndUsage",
  "ce:GetCostAndUsageWithResources",
] as const;

export interface ResourceMonthlyCost {
  resourceId: string;
  monthlyCost: number;
  service?: string;
  source: "cost-explorer" | "fixture-estimate";
}

export interface BillingAttribution {
  /** RESOURCE_ID (or parsed id) → monthly cost */
  byResourceId: Map<string, ResourceMonthlyCost>;
  monthlySpend?: number;
  currency: string;
  source: "cost-explorer" | "fixture";
  /** Currency unit Cost Explorer reported (live only). */
  unit?: string;
  warning?: string;
}

function clientOpts(region: string, credentials?: AwsCredentialProvider) {
  // Cost Explorer is a global endpoint; us-east-1 is the canonical region.
  const ceRegion = "us-east-1";
  return credentials
    ? { region: ceRegion, credentials }
    : { region: ceRegion };
}

function monthWindow(now = new Date()): { start: string; end: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const start = new Date(Date.UTC(y, m, 1));
  const end = new Date(Date.UTC(y, m + 1, 1));
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return { start: fmt(start), end: fmt(end) };
}

function parseAmount(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : 0;
}

/** Normalise CE RESOURCE_ID values (ARNs, vol-…, eipalloc-…, etc.). */
export function normaliseResourceId(raw: string): string[] {
  const keys = new Set<string>();
  keys.add(raw);
  // ARN tail after last /
  const slash = raw.lastIndexOf("/");
  if (slash >= 0 && slash < raw.length - 1) {
    keys.add(raw.slice(slash + 1));
  }
  // elastic-ip/eipalloc-… → eipalloc-…
  const eip = /eipalloc-[a-f0-9]+/i.exec(raw);
  if (eip) keys.add(eip[0]);
  const vol = /vol-[a-f0-9]+/i.exec(raw);
  if (vol) keys.add(vol[0]);
  const snap = /snap-[a-f0-9]+/i.exec(raw);
  if (snap) keys.add(snap[0]);
  const nat = /nat-[a-f0-9]+/i.exec(raw);
  if (nat) keys.add(nat[0]);
  // ALB: app/name/id
  const alb = /app\/[^/]+\/[a-f0-9]+/i.exec(raw);
  if (alb) keys.add(alb[0]);
  return [...keys];
}

export function lookupResourceCost(
  attribution: BillingAttribution,
  resourceId: string,
  fallback?: number
): ResourceMonthlyCost | undefined {
  const keys = normaliseResourceId(resourceId);
  for (const k of keys) {
    const hit = attribution.byResourceId.get(k);
    if (hit) return hit;
  }
  // Fixture map
  for (const k of keys) {
    if (FIXTURE_RESOURCE_MONTHLY[k] !== undefined) {
      return {
        resourceId: k,
        monthlyCost: FIXTURE_RESOURCE_MONTHLY[k],
        source: "fixture-estimate",
      };
    }
  }
  if (fallback !== undefined) {
    return {
      resourceId,
      monthlyCost: fallback,
      source: "fixture-estimate",
    };
  }
  return undefined;
}

export function estimateFromUnits(
  key: FixtureCostKey,
  units = 1
): number {
  return Math.round(FIXTURE_UNIT_COSTS[key] * units * 100) / 100;
}

function ingestResourceRows(
  map: Map<string, ResourceMonthlyCost>,
  groups: { Keys?: string[]; Metrics?: Record<string, { Amount?: string }> }[]
) {
  for (const g of groups) {
    const key = g.Keys?.[0];
    if (!key || key === "NoResourceId") continue;
    const amount = parseAmount(g.Metrics?.UnblendedCost?.Amount);
    if (amount <= 0) continue;
    for (const id of normaliseResourceId(key)) {
      const prev = map.get(id);
      map.set(id, {
        resourceId: id,
        monthlyCost: (prev?.monthlyCost ?? 0) + amount,
        source: "cost-explorer",
      });
    }
  }
}

type CeLike = Pick<CostExplorerClient, "send">;

/**
 * Cost Explorer answers GetCostAndUsageWithResources with AccessDeniedException
 * when resource-level data is not opted in (a payer setting), even though IAM
 * allows the call. That is not a permission problem: keep going with totals.
 */
export function isResourceDataNotEnabled(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /resource-level data granularity is an opt-in/i.test(msg) || /opt-in only feature/i.test(msg);
}

const ATTRIBUTED_SERVICES_FILTER = {
  Or: [
    "Amazon Elastic Compute Cloud - Compute",
    "EC2 - Other",
    "Amazon Elastic Load Balancing",
    "Amazon Virtual Private Cloud",
  ].map((service) => ({ Dimensions: { Key: "SERVICE" as const, Values: [service] } })),
};

interface AccountCostQuery {
  byResourceId: Map<string, ResourceMonthlyCost>;
  monthlySpend?: number;
  warning?: string;
  /** Set when CE denied access: callers fall back to fixture estimates. */
  deniedWarning?: string;
  /** Unit Cost Explorer reported amounts in (e.g. "USD"). */
  unit?: string;
}

/**
 * Query one account's month-to-date costs: RESOURCE_ID attribution
 * (GetCostAndUsageWithResources) + total spend (GetCostAndUsage by SERVICE).
 */
async function queryAccountCosts(client: CeLike, start: string, end: string): Promise<AccountCostQuery> {
  const byResourceId = new Map<string, ResourceMonthlyCost>();
  let monthlySpend: number | undefined;
  let warning: string | undefined;
  let unit: string | undefined;

  try {
    // Prefer resource-level attribution (requires CE resource granularity enabled).
    let next: string | undefined;
    do {
      // Filter is required by GetCostAndUsageWithResources — scope to services
      // our idle/cost checks attribute (EC2, ELB, VPC/NAT).
      const page: GetCostAndUsageWithResourcesCommandOutput = await client.send(
        new GetCostAndUsageWithResourcesCommand({
          TimePeriod: { Start: start, End: end },
          Granularity: "MONTHLY",
          Metrics: ["UnblendedCost"],
          Filter: ATTRIBUTED_SERVICES_FILTER,
          GroupBy: [{ Type: "DIMENSION", Key: "RESOURCE_ID" }],
          NextPageToken: next,
        })
      );
      for (const r of page.ResultsByTime ?? []) {
        ingestResourceRows(byResourceId, r.Groups ?? []);
      }
      next = page.NextPageToken;
    } while (next);
  } catch (err) {
    if (isResourceDataNotEnabled(err)) {
      warning =
        "Cost Explorer resource-level data isn't enabled (opt-in in the payer account's Cost Explorer settings), so per-resource savings use AWS list-price estimates. Account spend still comes from Cost Explorer.";
    } else if (isAccessDenied(err)) {
      return {
        byResourceId,
        deniedWarning: `Cost Explorer GetCostAndUsageWithResources denied — using list-price estimates. Grant ${COST_EXPLORER_ACTIONS.join(", ")}.`,
      };
    }
    else warning = `Cost Explorer resource attribution unavailable (${err instanceof Error ? err.message : String(err)}); falling back to SERVICE totals + fixture unit estimates.`;
  }

  try {
    const usage: GetCostAndUsageCommandOutput = await client.send(
      new GetCostAndUsageCommand({
        TimePeriod: { Start: start, End: end },
        Granularity: "MONTHLY",
        Metrics: ["UnblendedCost"],
        GroupBy: [{ Type: "DIMENSION", Key: "SERVICE" }],
      })
    );
    let spend = 0;
    for (const r of usage.ResultsByTime ?? []) {
      unit ??= r.Total?.UnblendedCost?.Unit ?? r.Groups?.[0]?.Metrics?.UnblendedCost?.Unit;
      spend += parseAmount(r.Total?.UnblendedCost?.Amount);
      for (const g of r.Groups ?? []) {
        spend += parseAmount(g.Metrics?.UnblendedCost?.Amount);
      }
    }
    // Prefer Total when present; Groups sum can double-count if Total also set.
    const totalOnly = (usage.ResultsByTime ?? []).reduce(
      (s, r) => s + parseAmount(r.Total?.UnblendedCost?.Amount),
      0
    );
    monthlySpend = totalOnly > 0 ? totalOnly : spend;
  } catch (err) {
    if (isAccessDenied(err)) {
      return {
        byResourceId,
        deniedWarning: `Cost Explorer GetCostAndUsage denied — using list-price estimates. Grant ${COST_EXPLORER_ACTIONS.join(", ")}.`,
      };
    }
    if (!warning) {
      warning = `Cost Explorer GetCostAndUsage failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  return { byResourceId, monthlySpend, warning, unit };
}

/** Seed fixture IDs so demos still attribute when CE has no matching rows. */
function seedFixtureIds(byResourceId: Map<string, ResourceMonthlyCost>): void {
  for (const [id, cost] of Object.entries(FIXTURE_RESOURCE_MONTHLY)) {
    if (!byResourceId.has(id)) {
      byResourceId.set(id, {
        resourceId: id,
        monthlyCost: cost,
        source: "fixture-estimate",
      });
    }
  }
}

/**
 * Fetch monthly UnblendedCost by RESOURCE_ID (and optional SERVICE rollup).
 * Uses GetCostAndUsageWithResources when available; otherwise GetCostAndUsage by SERVICE.
 */
export async function fetchBillingAttribution(opts: {
  currency: string;
  credentials?: AwsCredentialProvider;
  forceFixtures?: boolean;
  /** Injected in tests. */
  client?: CeLike;
}): Promise<BillingAttribution> {
  if (opts.forceFixtures) {
    return fixtureAttribution(opts.currency);
  }

  const { start, end } = monthWindow();
  const client = opts.client ?? new CostExplorerClient(awsConfig(clientOpts("us-east-1", opts.credentials)));
  const q = await queryAccountCosts(client, start, end);
  // Live scan without Cost Explorer data: per-resource list-price estimates
  // only. Never report the demo fixture spend as this account's spend.
  if (q.deniedWarning) {
    return { ...fixtureAttribution(opts.currency), monthlySpend: undefined, warning: q.deniedWarning };
  }

  if (q.byResourceId.size === 0 && q.monthlySpend === undefined) {
    return {
      ...fixtureAttribution(opts.currency),
      monthlySpend: undefined,
      warning: q.warning ?? "Cost Explorer returned no data — using list-price estimates.",
    };
  }

  seedFixtureIds(q.byResourceId);

  const warnings = [q.warning];
  if (q.unit && q.unit.toUpperCase() !== opts.currency.toUpperCase()) {
    warnings.push(
      `Cost Explorer reports this account in ${q.unit}, but SIGHTLINE_CURRENCY is ${opts.currency}. Sightline doesn't convert currencies, so set SIGHTLINE_CURRENCY=${q.unit}.`
    );
  }
  const warning = warnings.filter(Boolean).join(" ") || undefined;

  return {
    byResourceId: q.byResourceId,
    monthlySpend: q.monthlySpend,
    currency: opts.currency,
    source: "cost-explorer",
    ...(q.unit ? { unit: q.unit } : {}),
    warning,
  };
}

// ── Organizations: payer-level LINKED_ACCOUNT spend, per-account fallback ──

export type OrgBillingSource = "payer-linked-account" | "per-account" | "mixed" | "fixture";

export interface OrgBillingAttribution extends BillingAttribution {
  /** Month-to-date UnblendedCost per linked account (only accounts we know). */
  spendByAccount: Map<string, number>;
  billingSource: OrgBillingSource;
}

/**
 * Month-to-date spend per linked account (GetCostAndUsage grouped by
 * LINKED_ACCOUNT, paginated). In the management/payer account this covers
 * every member account; in a member account CE only returns that account.
 */
async function queryLinkedAccountSpend(client: CeLike, start: string, end: string): Promise<Map<string, number>> {
  const spend = new Map<string, number>();
  let next: string | undefined;
  do {
    const page: GetCostAndUsageCommandOutput = await client.send(
      new GetCostAndUsageCommand({
        TimePeriod: { Start: start, End: end },
        Granularity: "MONTHLY",
        Metrics: ["UnblendedCost"],
        GroupBy: [{ Type: "DIMENSION", Key: "LINKED_ACCOUNT" }],
        NextPageToken: next,
      })
    );
    for (const r of page.ResultsByTime ?? []) {
      for (const g of r.Groups ?? []) {
        const id = g.Keys?.[0];
        if (!id) continue;
        spend.set(id, (spend.get(id) ?? 0) + parseAmount(g.Metrics?.UnblendedCost?.Amount));
      }
    }
    next = page.NextPageToken;
  } while (next);
  return spend;
}

async function queryPayerResources(
  client: CeLike,
  start: string,
  end: string,
  into: Map<string, ResourceMonthlyCost>
): Promise<void> {
  let next: string | undefined;
  do {
    const page: GetCostAndUsageWithResourcesCommandOutput = await client.send(
      new GetCostAndUsageWithResourcesCommand({
        TimePeriod: { Start: start, End: end },
        Granularity: "MONTHLY",
        Metrics: ["UnblendedCost"],
        Filter: ATTRIBUTED_SERVICES_FILTER,
        GroupBy: [{ Type: "DIMENSION", Key: "RESOURCE_ID" }],
        NextPageToken: next,
      })
    );
    for (const r of page.ResultsByTime ?? []) ingestResourceRows(into, r.Groups ?? []);
    next = page.NextPageToken;
  } while (next);
}

export interface OrgBillingInput {
  currency: string;
  /** Accounts in the scan (spend reported for these only). */
  accountIds: string[];
  /** Org (management / delegated-admin) session; undefined = ambient credentials. */
  payerCredentials?: AwsCredentialProvider;
  /** Account id of the org session, when known. */
  payerAccountId?: string;
  /** Member sessions (accounts whose AssumeRole succeeded) for the per-account fallback. */
  memberCredentials: Map<string, AwsCredentialProvider>;
  forceFixtures?: boolean;
  /** Fixture spend per account (demo mode). */
  fixtureSpendByAccount?: Record<string, number>;
  /** Injected in tests. */
  clientFor?: (credentials?: AwsCredentialProvider) => CeLike;
}

/**
 * Org billing: one payer-level Cost Explorer query grouped by LINKED_ACCOUNT
 * (+ RESOURCE_ID attribution, which in the payer covers linked accounts),
 * falling back to per-account CE queries with member credentials for accounts
 * the payer query could not see. Cost Explorer is called once per org scan
 * (plus once per fallback account), never per region. Economics stay
 * deterministic: spend comes only from CE; per-resource costs fall back to
 * the same fixture unit estimates as single-account scans.
 */
export async function fetchOrgBillingAttribution(input: OrgBillingInput): Promise<OrgBillingAttribution> {
  const wanted = new Set(input.accountIds);
  if (input.forceFixtures) {
    const spendByAccount = new Map<string, number>();
    for (const [id, v] of Object.entries(input.fixtureSpendByAccount ?? {})) {
      if (wanted.has(id)) spendByAccount.set(id, v);
    }
    const base = fixtureAttribution(input.currency);
    const total = [...spendByAccount.values()].reduce((a, b) => a + b, 0);
    return {
      ...base,
      monthlySpend: spendByAccount.size > 0 ? Math.round(total * 100) / 100 : base.monthlySpend,
      spendByAccount,
      billingSource: "fixture",
    };
  }

  const clientFor =
    input.clientFor ?? ((c?: AwsCredentialProvider) => new CostExplorerClient(awsConfig(clientOpts("us-east-1", c))));
  const { start, end } = monthWindow();
  const byResourceId = new Map<string, ResourceMonthlyCost>();
  const spendByAccount = new Map<string, number>();
  const warnings: string[] = [];
  const payer = clientFor(input.payerCredentials);

  let payerSpend: Map<string, number> | undefined;
  try {
    payerSpend = await queryLinkedAccountSpend(payer, start, end);
  } catch (err) {
    warnings.push(
      `Payer-level Cost Explorer (GetCostAndUsage by LINKED_ACCOUNT) ${isAccessDenied(err) ? "denied" : "failed"}: ${err instanceof Error ? err.message : String(err)}; falling back to per-account queries.`
    );
  }
  let payerResourcesOk = false;
  if (payerSpend) {
    try {
      await queryPayerResources(payer, start, end, byResourceId);
      payerResourcesOk = true;
    } catch (err) {
      warnings.push(
        `Payer-level RESOURCE_ID attribution unavailable (${err instanceof Error ? err.message : String(err)}); using fixture unit estimates for unmatched resources.`
      );
    }
  }

  // The payer query is authoritative when it sees any account besides its own
  // (i.e. it really is the management/payer account); missing accounts then
  // simply had no spend this month.
  const payerAuthoritative =
    !!payerSpend && [...payerSpend.keys()].some((id) => id !== input.payerAccountId);
  if (payerSpend) {
    for (const id of wanted) {
      const v = payerSpend.get(id);
      if (v !== undefined) spendByAccount.set(id, v);
      else if (payerAuthoritative) spendByAccount.set(id, 0);
    }
  }

  const fallback = [...wanted].filter((id) => !spendByAccount.has(id)).sort();
  let fallbackUsed = 0;
  for (const id of fallback) {
    const creds = input.memberCredentials.get(id);
    if (!creds) continue; // e.g. AssumeRole failed: spend unknown
    const q = await queryAccountCosts(clientFor(creds), start, end);
    if (q.deniedWarning) {
      warnings.push(`Account ${id}: ${q.deniedWarning}`);
      continue;
    }
    if (q.warning) warnings.push(`Account ${id}: ${q.warning}`);
    if (q.monthlySpend !== undefined) {
      spendByAccount.set(id, q.monthlySpend);
      fallbackUsed++;
    }
    for (const [k, v] of q.byResourceId) if (!byResourceId.has(k)) byResourceId.set(k, v);
  }

  const payerUsed = !!payerSpend && [...wanted].some((id) => payerSpend!.has(id) || payerAuthoritative);
  const billingSource: OrgBillingSource =
    payerUsed && fallbackUsed > 0
      ? "mixed"
      : payerUsed
        ? "payer-linked-account"
        : fallbackUsed > 0
          ? "per-account"
          : "fixture";

  if (spendByAccount.size === 0 && byResourceId.size === 0) {
    return {
      ...fixtureAttribution(input.currency),
      // Never present fixture spend as an org's real spend.
      monthlySpend: undefined,
      spendByAccount,
      billingSource: "fixture",
      warning: [...warnings, "Cost Explorer returned no data for the organization — using fixture unit estimates."].join(" "),
    };
  }

  seedFixtureIds(byResourceId);
  const total = [...spendByAccount.values()].reduce((a, b) => a + b, 0);
  return {
    byResourceId,
    monthlySpend: spendByAccount.size > 0 ? Math.round(total * 100) / 100 : undefined,
    currency: input.currency,
    source: payerResourcesOk || fallbackUsed > 0 || spendByAccount.size > 0 ? "cost-explorer" : "fixture",
    spendByAccount,
    billingSource,
    ...(warnings.length ? { warning: warnings.join(" ") } : {}),
  };
}

export function fixtureAttribution(currency: string): BillingAttribution {
  const byResourceId = new Map<string, ResourceMonthlyCost>();
  for (const [id, cost] of Object.entries(FIXTURE_RESOURCE_MONTHLY)) {
    byResourceId.set(id, {
      resourceId: id,
      monthlyCost: cost,
      source: "fixture-estimate",
    });
  }
  return {
    byResourceId,
    monthlySpend: FIXTURE_MONTHLY_SPEND,
    currency,
    source: "fixture",
  };
}
