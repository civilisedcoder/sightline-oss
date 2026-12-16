"use client";

import type { AccountScanStatus, ScanRun } from "@/lib/scan-engine";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import { savingsRunCounts } from "@/lib/scan-engine/savings-filter";

export const ALL_REGIONS = "__all__";
export const ALL_ACCOUNTS = "__all__";

/** Scan scope chosen in the toolbar ("" = the connection's default). */
export type ScopeChoice = "" | "account" | "organization";

/** "acme-prod (210987654321)" or the bare account id. */
export function accountDisplay(accountId: string, accountName?: string): string {
  return accountName ? `${accountName} (${accountId})` : accountId;
}

/** Account options: scanned accounts first (ScanResult.accounts), then any extra ids present in results. */
export function accountOptions(
  scanned: { accountId: string; accountName?: string }[] | undefined,
  present: { accountId: string; accountName?: string }[]
): { accountId: string; accountName?: string }[] {
  const out: { accountId: string; accountName?: string }[] = [];
  const seen = new Set<string>();
  for (const a of [
    ...(scanned ?? []),
    ...[...present].sort((x, y) => x.accountId.localeCompare(y.accountId)),
  ]) {
    if (seen.has(a.accountId)) continue;
    seen.add(a.accountId);
    out.push(a);
  }
  return out;
}

export function AccountFilter(props: {
  value: string;
  options: { accountId: string; accountName?: string }[];
  counts: Record<string, number>;
  onChange: (v: string) => void;
}) {
  const total = Object.values(props.counts).reduce((a, b) => a + b, 0);
  return (
    <label className="inline-field">
      <span>Filter account</span>
      <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
        <option value={ALL_ACCOUNTS}>All accounts ({total})</option>
        {props.options.map((a) => (
          <option key={a.accountId} value={a.accountId}>
            {accountDisplay(a.accountId, a.accountName)} ({props.counts[a.accountId] ?? 0})
          </option>
        ))}
      </select>
    </label>
  );
}

export function ScopeSelect(props: {
  value: ScopeChoice;
  onChange: (v: ScopeChoice) => void;
  disabled?: boolean;
}) {
  return (
    <label className="inline-field">
      <span>Scope</span>
      <select
        value={props.value}
        disabled={props.disabled}
        title="Organization scans every ACTIVE member account (fixture demo without AWS credentials)."
        onChange={(e) => props.onChange(e.target.value as ScopeChoice)}
      >
        <option value="">Connection default</option>
        <option value="account">Single account</option>
        <option value="organization">Organization</option>
      </select>
    </label>
  );
}

/** Region options for a filter: scanned regions first, then any extra labels (e.g. S3 bucket regions, "global"). */
export function regionOptions(
  scanned: string[] | undefined,
  present: string[]
): string[] {
  const out: string[] = [];
  for (const r of [...(scanned ?? []), ...[...present].sort()]) {
    if (!out.includes(r)) out.push(r);
  }
  return out;
}

/** Parse the "regions to scan" input into the API body value (undefined = server default). */
export function regionsInputToBody(value: string): string[] | string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.toLowerCase() === "all") return "all";
  return trimmed
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);
}

export function RegionScanInput(props: {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="inline-field">
      <span>Regions</span>
      <input
        type="text"
        value={props.value}
        disabled={props.disabled}
        placeholder="default (SIGHTLINE_REGIONS / all enabled)"
        title='Comma-separated, e.g. "eu-west-1,us-east-1", or "all". Empty = server default.'
        onChange={(e) => props.onChange(e.target.value)}
      />
    </label>
  );
}

export function RegionFilter(props: {
  value: string;
  options: string[];
  counts: Record<string, number>;
  onChange: (v: string) => void;
}) {
  const total = Object.values(props.counts).reduce((a, b) => a + b, 0);
  return (
    <label className="inline-field">
      <span>Filter region</span>
      <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
        <option value={ALL_REGIONS}>All regions ({total})</option>
        {props.options.map((r) => (
          <option key={r} value={r}>
            {r} ({props.counts[r] ?? 0})
          </option>
        ))}
      </select>
    </label>
  );
}

/** Per-region / per-account opportunity counts with $0 hygiene left out (see savings-filter.ts). */
type RunCounts = ReturnType<typeof savingsRunCounts> | null;

function AccountsTable({ accounts, sym = "", counts = null }: { accounts: AccountScanStatus[]; sym?: string; counts?: RunCounts }) {
  return (
    <div className="table-wrap">
    <table className="opp-table run-table" aria-label="Accounts">
      <thead>
        <tr>
          <th>Account</th>
          <th>Status</th>
          <th>Regions</th>
          <th>Findings</th>
          <th>Opportunities</th>
          <th>Potential / mo</th>
          <th>Duration</th>
          <th>Errors</th>
        </tr>
      </thead>
      <tbody>
        {accounts.map((a) => (
          <tr key={a.accountId}>
            <td className="account-cell">
              {accountDisplay(a.accountId, a.accountName)}
              {a.roleArn && <div className="meta">{a.roleArn}</div>}
            </td>
            <td>
              <span className={`badge run-${a.status}`}>{a.status}</span>
            </td>
            <td>
              {a.regions.length > 0
                ? a.regionStatuses.map((r) => (
                    <span
                      key={r.region}
                      className={`badge run-${r.status}`}
                      title={r.errors.map((e) => `${e.checkId}: ${e.message}`).join(" · ") || r.status}
                    >
                      {r.region}
                    </span>
                  ))
                : "—"}
              {a.regionWarning && <div className="meta">{a.regionWarning}</div>}
            </td>
            <td>{a.counts.findings}</td>
            <td>{counts ? counts.byAccount(a.accountId) : a.counts.opportunities}</td>
            <td className="money-cell">
              {sym}
              {a.potentialMonthlySaving.toFixed(2)}
              {a.monthlySpend !== undefined && (
                <div className="meta">
                  spend {sym}
                  {a.monthlySpend.toFixed(2)}
                </div>
              )}
            </td>
            <td>{a.durationMs} ms</td>
            <td className="meta">
              {[...a.errors, ...a.global.errors].map((e) => `${e.checkId}: ${e.message}`).join(" · ") ||
                "—"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}

export function ScanRunPanel({ run, sym = "", opportunities }: { run: ScanRun; sym?: string; opportunities?: readonly CostOpportunity[] }) {
  const counts: RunCounts = opportunities ? savingsRunCounts(opportunities) : null;
  if (run.scope === "organization") return <OrgScanRunPanel run={run} sym={sym} counts={counts} />;
  return (
    <details className="card scan-run" open={run.status !== "succeeded"}>
      <summary>
        <strong>Scan run</strong>{" "}
        <span className={`badge run-${run.status}`}>{run.status}</span>{" "}
        <span className="meta">
          {run.regions.length} region{run.regions.length === 1 ? "" : "s"} (
          {run.regionSource}) · {run.counts.regionsSucceeded} ok
          {run.counts.regionsPartial ? ` · ${run.counts.regionsPartial} partial` : ""}
          {run.counts.regionsFailed ? ` · ${run.counts.regionsFailed} failed` : ""} ·{" "}
          {run.counts.findings} findings · {counts ? counts.total : run.counts.opportunities} opportunities ·
          concurrency {run.concurrency} · id {run.id.slice(0, 8)}
        </span>
      </summary>
      {run.regionWarning && (
        <p className="meta" role="status">
          <strong>Regions:</strong> {run.regionWarning}
        </p>
      )}
      <div className="table-wrap">
      <table className="opp-table run-table">
        <thead>
          <tr>
            <th>Region</th>
            <th>Status</th>
            <th>Findings</th>
            <th>Opportunities</th>
            <th>Checks failed</th>
            <th>Duration</th>
            <th>Errors</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>global (IAM, S3, Cost Explorer)</td>
            <td>
              <span className={`badge run-${run.global.status}`}>{run.global.status}</span>
            </td>
            <td>{run.global.findingCount}</td>
            <td>—</td>
            <td>
              {run.global.checksFailed}/{run.global.checksRun}
            </td>
            <td>—</td>
            <td className="meta">
              {run.global.errors.map((e) => `${e.checkId}: ${e.message}`).join(" · ") || "—"}
            </td>
          </tr>
          {run.regionStatuses.map((r) => (
            <tr key={r.region}>
              <td>{r.region}</td>
              <td>
                <span className={`badge run-${r.status}`}>{r.status}</span>
              </td>
              <td>{r.findingCount}</td>
              <td>{counts ? counts.byRegion(r.region, r.accountId) : r.opportunityCount}</td>
              <td>
                {r.checksFailed}/{r.checksRun}
              </td>
              <td>{r.durationMs} ms</td>
              <td className="meta">
                {r.errors.map((e) => `${e.checkId}: ${e.message}`).join(" · ") || "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </details>
  );
}

function OrgScanRunPanel({ run, sym, counts }: { run: ScanRun; sym: string; counts: RunCounts }) {
  const accounts = run.accounts ?? [];
  const org = run.organization;
  return (
    <details className="card scan-run" open={run.status !== "succeeded"}>
      <summary>
        <strong>Scan run (organization)</strong>{" "}
        <span className={`badge run-${run.status}`}>{run.status}</span>{" "}
        <span className="meta">
          {accounts.length} account{accounts.length === 1 ? "" : "s"} ·{" "}
          {run.counts.accountsSucceeded ?? 0} ok
          {run.counts.accountsPartial ? ` · ${run.counts.accountsPartial} partial` : ""}
          {run.counts.accountsFailed ? ` · ${run.counts.accountsFailed} failed` : ""} ·{" "}
          {run.regions.length} region{run.regions.length === 1 ? "" : "s"} ·{" "}
          {run.counts.findings} findings · {counts ? counts.total : run.counts.opportunities} opportunities · account
          concurrency {run.accountConcurrency ?? "—"} × region concurrency {run.concurrency} · id{" "}
          {run.id.slice(0, 8)}
        </span>
      </summary>
      {org && (
        <p className="meta">
          {org.organizationId ? `Org ${org.organizationId} · ` : ""}
          {org.managementAccountId ? `management ${org.managementAccountId} · ` : ""}
          member role <code>{org.memberRoleName}</code> · accounts {org.accountSource} (
          {org.selectedAccounts} selected of {org.discoveredAccounts} ACTIVE)
          {org.includeAccounts?.length ? ` · include ${org.includeAccounts.join(", ")}` : ""}
          {org.excludeAccounts?.length ? ` · exclude ${org.excludeAccounts.join(", ")}` : ""}
          {org.ouIds?.length ? ` · OUs ${org.ouIds.join(", ")}` : ""}
          {org.billingSource ? ` · billing ${org.billingSource}` : ""}
        </p>
      )}
      {org?.warning && (
        <p className="meta" role="status">
          <strong>Accounts:</strong> {org.warning}
        </p>
      )}
      <AccountsTable accounts={accounts} sym={sym} counts={counts} />
    </details>
  );
}
