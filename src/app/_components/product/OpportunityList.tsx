"use client";

import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import { categoryLabel, confidenceBand, money, pct, savingText } from "./format";

/** Opportunities ranked by monthly saving; click a row to open the drawer. */
export function OpportunityList({
  items,
  onOpen,
  limit,
}: {
  items: CostOpportunity[];
  onOpen: (o: CostOpportunity) => void;
  limit?: number;
}) {
  const ranked = [...items]
    .sort((a, b) => b.economics.estimatedMonthlySaving - a.economics.estimatedMonthlySaving)
    .slice(0, limit ?? items.length);
  if (ranked.length === 0) return <div className="empty-state">No cost opportunities in this scan.</div>;
  return (
    <ol className="opp-list">
      {ranked.map((o, i) => {
        const band = confidenceBand(o.analysis.confidence);
        return (
          <li key={o.id}>
            <button type="button" className="opp-row" onClick={() => onOpen(o)}>
              <span className="opp-rank" aria-hidden="true">
                {i + 1}
              </span>
              <span className="opp-main">
                <span className="opp-title">{o.recommendation.summary}</span>
                <span className="opp-meta">
                  <span className="mono">{o.resource.id}</span> · {o.resource.accountName ?? o.resource.accountId} ·{" "}
                  {o.resource.region}
                </span>
                <span className="opp-chips">
                  {o.status === "realised" && <span className="chip conf-high" title="Saving verified in billing data after the IaC change merged">realised {money(o.verification?.realisedMonthlySaving, o.economics.currency)}/mo</span>}
                  <span className="chip">{categoryLabel(o.analysis.category)}</span>
                  <span className={`chip conf-${band}`}>{pct(o.analysis.confidence)} confidence</span>
                  <span className="chip">risk {o.analysis.risk}</span>
                  <span className="chip">effort {o.analysis.effort}</span>
                </span>
              </span>
              <span className="opp-money">
                <strong>{savingText(o)}</strong>
                <span className="muted small">/mo</span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
