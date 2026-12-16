"use client";

import { useState } from "react";
import type { CommitmentResult, Payment, Term } from "@/lib/commitments/commitments";
import { money } from "./format";
import { useJson } from "./useJson";

const TERM_LABEL: Record<Term, string> = { ONE_YEAR: "1 year", THREE_YEARS: "3 years" };
const PAY_LABEL: Record<Payment, string> = { NO_UPFRONT: "No upfront", PARTIAL_UPFRONT: "Partial upfront", ALL_UPFRONT: "All upfront" };
const TERMS = Object.keys(TERM_LABEL) as Term[];
const PAYMENTS = Object.keys(PAY_LABEL) as Payment[];
const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);

/** RI / Savings Plans coverage, utilisation and purchase recommendations (recommend only). */
/**
 * Warnings that share the same reason ("<report>: <reason>") are shown once as a summary,
 * with the affected reports listed behind a disclosure, instead of one banner per report.
 */
function CommitmentWarnings({ warnings }: { warnings: readonly string[] }) {
  const groups = new Map<string, string[]>();
  for (const w of warnings) {
    const i = w.indexOf(": ");
    const label = i > 0 ? w.slice(0, i) : "";
    const reason = i > 0 ? w.slice(i + 2) : w;
    groups.set(reason, [...(groups.get(reason) ?? []), label]);
  }
  return (
    <>
      {[...groups].map(([reason, labels]) => (
        <div key={reason} className="notice warn" role="note">
          {labels.length <= 1 ? (
            labels[0] ? `${labels[0]}: ${reason}` : reason
          ) : (
            <details className="disclosure">
              <summary>
                {labels.length} commitment reports could not be loaded: {reason}
              </summary>
              <ul className="small">
                {labels.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      ))}
    </>
  );
}

export function CommitmentsView() {
  const [term, setTerm] = useState<Term>("ONE_YEAR");
  const [payment, setPayment] = useState<Payment>("NO_UPFRONT");
  const [demo, setDemo] = useState(false);
  const { data, error, loading } = useJson<CommitmentResult>(`/api/aws/commitments?term=${term}&payment=${payment}${demo ? "&demo=1" : ""}`);

  return (
    <div className="page">
      <header className="page-head">
        <h1>Commitments</h1>
        <p className="muted">Savings Plans and Reserved Instance coverage, utilisation and AWS purchase recommendations. Sightline only recommends: it never buys a commitment.</p>
      </header>
      <div className="panel cost-controls" aria-label="Recommendation options">
        <label className="field">
          <span className="field-label">Term</span>
          <select value={term} onChange={(e) => setTerm(e.target.value as Term)}>
            {TERMS.map((t) => (
              <option key={t} value={t}>
                {TERM_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Payment</span>
          <select value={payment} onChange={(e) => setPayment(e.target.value as Payment)}>
            {PAYMENTS.map((t) => (
              <option key={t} value={t}>
                {PAY_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="small">
          <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> Demo data
        </label>
      </div>
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {loading && !data && <div className="empty-state">Loading…</div>}
      {data && (
        <>
          {data.source === "fixture" && <div className="demo-banner">Demo recommendations, not your account.</div>}
          <CommitmentWarnings warnings={data.warnings} />
          <section className="stats" aria-label="Coverage and utilisation">
            <div className="stat">
              <div className="stat-label">Savings Plans coverage</div>
              <div className="stat-value">{pct(data.summary.savingsPlans.coveragePercent)}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Savings Plans utilisation</div>
              <div className="stat-value">{pct(data.summary.savingsPlans.utilizationPercent)}</div>
            </div>
            <div className="stat">
              <div className="stat-label">RI coverage (hours)</div>
              <div className="stat-value">{pct(data.summary.reservations.coveragePercent)}</div>
            </div>
            <div className="stat">
              <div className="stat-label">RI utilisation</div>
              <div className="stat-value">{pct(data.summary.reservations.utilizationPercent)}</div>
            </div>
          </section>
          <section className="panel">
            <h2 className="panel-title">Recommendations ({data.opportunities.length})</h2>
            <p className="muted small">
              {TERM_LABEL[term]}, {PAY_LABEL[payment].toLowerCase()}, based on {data.window.start} to {data.window.end}. Break-even is when the upfront payment has been repaid by monthly savings.
            </p>
            {!data.opportunities.length ? (
              <p className="muted small">No purchase recommendations for these options.</p>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Commitment</th>
                    <th scope="col" className="num">Upfront</th>
                    <th scope="col" className="num">Monthly</th>
                    <th scope="col" className="num">Saving / month</th>
                    <th scope="col" className="num">Break-even</th>
                    <th scope="col">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {data.opportunities.map((o) => (
                    <tr key={o.id}>
                      <td>
                        <strong>{o.commitment?.offering}</strong>
                        <div className="muted small">{o.recommendation.summary}</div>
                      </td>
                      <td className="num">{money(o.commitment?.upfrontCost ?? 0, o.economics.currency)}</td>
                      <td className="num">{money(o.commitment?.recurringMonthlyCost ?? 0, o.economics.currency)}</td>
                      <td className="num">
                        {money(o.economics.estimatedMonthlySaving, o.economics.currency)} <span className="muted small">({o.economics.savingPercent}%)</span>
                      </td>
                      <td className="num">{o.commitment ? (o.commitment.breakEvenMonths === 0 ? "Immediate" : `${o.commitment.breakEvenMonths} mo`) : "—"}</td>
                      <td className="small">{o.recommendation.reasoning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </div>
  );
}
