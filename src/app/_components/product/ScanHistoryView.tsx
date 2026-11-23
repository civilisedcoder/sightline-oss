import type { ScanRun } from "@/lib/scan-engine/types";
import { duration, money } from "./format";

/** Scan runs with per-account and per-region status. */
export function ScanHistoryView({ runs, currency = "USD" }: { runs: ScanRun[]; currency?: string }) {
  if (runs.length === 0) return <div className="empty-state">No scans yet. Run a scan from the dashboard.</div>;
  return (
    <ul className="run-list">
      {runs.map((run) => {
        const ms = run.finishedAt ? Date.parse(run.finishedAt) - Date.parse(run.startedAt) : undefined;
        const accounts = run.accounts ?? [];
        return (
          <li key={run.id} className="panel">
            <details>
              <summary className="run-summary">
                <span className={`chip status-${run.status}`}>{run.status}</span>
                <span>
                  <strong>{new Date(run.startedAt).toLocaleString("en-GB")}</strong>
                  <span className="muted small">
                    {" "}
                    · {run.scope === "organization" ? `organisation · ${accounts.length} accounts` : `account ${run.accountLabel ?? run.accountId}`} ·{" "}
                    {run.regions.length} regions · {run.mode}
                  </span>
                </span>
                <span className="muted small run-right">
                  {run.counts.opportunities} opportunities · {run.counts.findings} findings · {duration(ms)}
                </span>
              </summary>
              {accounts.length > 0 && (
                <div className="table-scroll">
                  <table className="data-table">
                    <caption className="sr-only">Accounts in this scan</caption>
                    <thead>
                      <tr>
                        <th scope="col">Account</th>
                        <th scope="col">Status</th>
                        <th scope="col">Regions</th>
                        <th scope="col">Saving / mo</th>
                        <th scope="col">Errors</th>
                      </tr>
                    </thead>
                    <tbody>
                      {accounts.map((a) => (
                        <tr key={a.accountId}>
                          <td>
                            {a.accountName ?? a.accountId} <span className="mono muted small">{a.accountName ? a.accountId : ""}</span>
                          </td>
                          <td>
                            <span className={`chip status-${a.status}`}>{a.status}</span>
                          </td>
                          <td>
                            {a.regionStatuses.map((r) => (
                              <span key={r.region} className={`chip status-${r.status}`} title={`${r.region}: ${r.status}`}>
                                {r.region}
                              </span>
                            ))}
                          </td>
                          <td className="num">{money(a.potentialMonthlySaving, currency)}</td>
                          <td className="small">{a.errors.map((e) => `${e.checkId}: ${e.message}`).join("; ") || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {accounts.length === 0 && (
                <div className="opp-chips">
                  {run.regionStatuses.map((r) => (
                    <span key={`${r.accountId ?? ""}${r.region}`} className={`chip status-${r.status}`}>
                      {r.region} · {r.status}
                    </span>
                  ))}
                </div>
              )}
              {run.regionWarning && <p className="small muted">{run.regionWarning}</p>}
              {run.organization?.warning && <p className="small muted">{run.organization.warning}</p>}
            </details>
          </li>
        );
      })}
    </ul>
  );
}
