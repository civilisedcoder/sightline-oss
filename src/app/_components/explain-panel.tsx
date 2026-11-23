"use client";

import { useState } from "react";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import type { ExplanationResult } from "@/lib/llm/explain/explainer";
import { formatMoney } from "@/lib/currency";

interface ExplainResponse extends Partial<ExplanationResult> {
  error?: string;
  detail?: string;
}

/** "Explain" button + panel for one opportunity (AI layer). Figures shown are deterministic. */
export function ExplainButton({ opportunity }: { opportunity: CostOpportunity }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ExplanationResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load(force = false) {
    setOpen(true);
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/opportunities/${encodeURIComponent(opportunity.id)}/explain`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force, opportunity }),
      });
      const data = (await res.json().catch(() => ({}))) as ExplainResponse;
      if (!res.ok) throw new Error(data.detail ?? data.error ?? `Explain failed (${res.status})`);
      setResult(data as ExplanationResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  if (!open) {
    return (
      <button type="button" className="link-button" onClick={() => void load()}>
        Explain
      </button>
    );
  }

  const d = result?.deterministic;
  return (
    <div className="explain-panel">
      {loading && <div className="meta">Asking the model…</div>}
      {error && (
        <div className="meta" role="alert">
          <strong>Error:</strong> {error}
        </div>
      )}
      {result && !loading && (
        <>
          <p>{result.explanation.summary}</p>
          <p className="meta">
            <strong>Why it&apos;s waste:</strong> {result.explanation.whyWaste}
          </p>
          <div className="meta">
            <strong>Risks:</strong>
            <ul>
              {result.explanation.risks.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          </div>
          <div className="meta">
            <strong>Verify before acting:</strong>
            <ol>
              {result.explanation.verificationSteps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </div>
          <p className="meta">
            <strong>Next:</strong> {result.explanation.nextAction}
          </p>
          {d && (
            <p className="meta">
              Figures (deterministic): saving {formatMoney(d.estimatedMonthlySaving, d.currency)}/mo ·{" "}
              {formatMoney(d.estimatedAnnualSaving, d.currency)}/yr of{" "}
              {formatMoney(d.currentMonthlyCost, d.currency)}/mo · confidence{" "}
              {(d.confidence * 100).toFixed(0)}%
            </p>
          )}
          {result.figureCheck.status === "stripped" && (
            <p className="meta explain-warning" role="status">
              Removed {result.figureCheck.removed.length} figure
              {result.figureCheck.removed.length === 1 ? "" : "s"} the model stated that did not match
              Sightline&apos;s calculated values.
            </p>
          )}
          <div className="meta">
            AI explanation · {result.provider}/{result.model}
            {result.cached ? " · cached" : ""} ·{" "}
            <button type="button" className="link-button" onClick={() => void load(true)}>
              Regenerate
            </button>{" "}
            ·{" "}
            <button type="button" className="link-button" onClick={() => setOpen(false)}>
              Hide
            </button>
          </div>
        </>
      )}
      {!result && !loading && (
        <button type="button" className="link-button" onClick={() => setOpen(false)}>
          Hide
        </button>
      )}
    </div>
  );
}
