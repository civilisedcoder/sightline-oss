import type { ScanRun } from "@/lib/scan-engine/types";
import { money } from "./format";

/** Accounts covered by the most recent scan run. */
export function AccountsView({ run, currency = "USD" }: { run: ScanRun | undefined; currency?: string }) {
  if (!run) return <div className="empty-state">No accounts scanned yet.</div>;
  const accounts = run.accounts ?? [];
  return (
    <div className="account-grid">
      {accounts.map((a) => (
        <article key={a.accountId} className="panel account-card">
          <div className="panel-head">
            <h3 className="panel-title">{a.accountName ?? a.accountId}</h3>
            <span className={`chip status-${a.status}`}>{a.status}</span>
          </div>
          <div className="mono small muted">{a.accountId}</div>
          <div className="stat-value saving">{money(a.potentialMonthlySaving, currency)}<span className="muted small"> /mo</span></div>
          <div className="small muted">
            {a.counts.opportunities} opportunities · {a.counts.findings} findings · {a.regions.length} regions
            {a.monthlySpend !== undefined ? ` · spend ${money(a.monthlySpend, currency)}` : ""}
          </div>
          {a.roleArn && <div className="mono small muted">{a.roleArn}</div>}
          {a.errors.length > 0 && <p className="small error-text">{a.errors.map((e) => e.message).join("; ")}</p>}
        </article>
      ))}
      {accounts.length === 0 && <div className="empty-state">Account {run.accountId}</div>}
    </div>
  );
}
