"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import { JiraButton } from "./JiraButton";
import { categoryLabel, checkLabel, confidenceBand, evidenceSummary, lookbackLabel, money, pct, savingText } from "./format";

/**
 * Side drawer with the full evidence, economics and analysis for one
 * opportunity. `explain` renders the AI panel (live) or a demo note.
 */
export function OpportunityDrawer({
  opportunity: o,
  onClose,
  explain,
  ticketable,
}: {
  opportunity: CostOpportunity | null;
  onClose: () => void;
  explain?: ReactNode;
  /** Live app only: show "Create Jira ticket" (never in demo). */
  ticketable?: boolean;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);

  // Keep the latest onClose without re-running the focus effect on every parent render.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const openId = o?.id;

  useEffect(() => {
    if (!openId) return;
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      // Return focus to the row button that opened the drawer.
      if (opener && document.contains(opener)) opener.focus();
    };
  }, [openId]);

  if (!o) return null;
  const band = confidenceBand(o.analysis.confidence);

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="drawer-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-head">
          <div>
            <div className="eyebrow">{categoryLabel(o.analysis.category)}</div>
            <h2 id="drawer-title">{o.recommendation.summary}</h2>
            <div className="muted small mono">{o.resource.arn ?? o.resource.id}</div>
            {o.status === "realised" && (
              <div className="notice small" role="status">
                Realised: billing data shows {money(o.verification?.realisedMonthlySaving, o.economics.currency)}/month saved after the IaC change merged
                {o.verification?.implementedAt ? ` on ${o.verification.implementedAt.slice(0, 10)}` : ""} (predicted {money(o.verification?.predictedMonthlySaving ?? o.economics.estimatedMonthlySaving, o.economics.currency)}).
              </div>
            )}
          </div>
          <button ref={closeRef} type="button" className="icon-button" onClick={onClose} aria-label="Close details">
            ✕
          </button>
        </header>

        <div className="drawer-money">
          <div>
            <div className="stat-label">Saving / month</div>
            <div className="stat-value saving">{savingText(o)}</div>
            {o.economics.basis ? <div className="muted small">{o.economics.basis}</div> : null}
          </div>
          <div>
            <div className="stat-label">Saving / year</div>
            <div className="stat-value">{o.economics.savingUnknown ? "Unknown" : money(o.economics.estimatedAnnualSaving, o.economics.currency)}</div>
          </div>
          <div>
            <div className="stat-label">Current cost / month</div>
            <div className="stat-value">{money(o.economics.currentMonthlyCost, o.economics.currency)}</div>
          </div>
        </div>

        <dl className="facts">
          <div>
            <dt>Confidence</dt>
            <dd>
              <span className={`chip conf-${band}`}>
                {pct(o.analysis.confidence)} {band}
              </span>
            </dd>
          </div>
          <div>
            <dt>Risk</dt>
            <dd>{o.analysis.risk}</dd>
          </div>
          <div>
            <dt>Effort</dt>
            <dd>{o.analysis.effort}</dd>
          </div>
          <div>
            <dt>Lookback</dt>
            <dd>{lookbackLabel(o.analysis.lookbackDays)}</dd>
          </div>
          <div>
            <dt>Account</dt>
            <dd>
              {o.resource.accountName ? `${o.resource.accountName} · ` : ""}
              <span className="mono">{o.resource.accountId}</span>
            </dd>
          </div>
          <div>
            <dt>Region</dt>
            <dd>{o.resource.region}</dd>
          </div>
          <div>
            <dt>Resource type</dt>
            <dd>{o.resource.type}</dd>
          </div>
          <div>
            <dt>Check</dt>
            <dd>
              {checkLabel(o.checkId)}
              <span className="mono small muted check-id">{o.checkId}</span>
            </dd>
          </div>
        </dl>

        <section>
          <h3 className="panel-title">Why</h3>
          <p>{o.recommendation.reasoning}</p>
          {o.recommendation.implementation && (
            <>
              <h3 className="panel-title">How to fix</h3>
              <p>{o.recommendation.implementation}</p>
            </>
          )}
        </section>

        <section>
          <h3 className="panel-title">Evidence</h3>
          <ul className="evidence">
            {o.evidence.map((e, i) => (
              <li key={i}>
                {evidenceSummary(e)}
                {typeof e !== "string" && e.links && e.links.length > 0 && (
                  <div className="small">
                    {e.links.map((l) => (
                      <a key={l} href={l} target="_blank" rel="noreferrer">
                        {l}
                      </a>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {Object.keys(o.resource.tags).length > 0 && (
            <div className="tags">
              {Object.entries(o.resource.tags).map(([k, v]) => (
                <span key={k} className="chip">
                  {k}={v}
                </span>
              ))}
            </div>
          )}
        </section>

        {ticketable && (
          <section>
            <JiraButton kind="opportunity" id={o.id} />
          </section>
        )}

        {explain && (
          <section>
            <h3 className="panel-title">AI explanation</h3>
            {explain}
          </section>
        )}
        <p className="muted small">
          Figures are calculated deterministically from billing data and resource metrics. Any AI text explains them; it
          never sets them.
        </p>
      </aside>
    </div>
  );
}
