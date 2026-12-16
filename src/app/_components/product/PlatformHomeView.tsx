"use client";

import Link from "next/link";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import { MODULES, getModule, moduleForOpportunity, summarisePlatform, type ModuleId } from "@/lib/modules/registry";
import { hygieneOpportunities } from "@/lib/scan-engine/savings-filter";
import { categoryLabel, money, savingText } from "./format";

/**
 * Platform home: cross-module total ranked by money saved, then a card per
 * module (active and coming soon). Pure view; used by /app and /demo.
 */
export function PlatformHomeView({
  opportunities,
  currency,
  onOpen,
  onModule,
  onSetup,
  enabled,
  limit = 8,
}: {
  opportunities: CostOpportunity[];
  currency: string;
  onOpen: (o: CostOpportunity) => void;
  onModule: (id: ModuleId) => void;
  /** Open a module's setup guide (Home "Set up" cards). */
  onSetup?: (id: ModuleId) => void;
  /** Enabled modules; others get a "Set up" card and are left out of totals. Omit = all active. */
  enabled?: ModuleId[];
  limit?: number;
}) {
  const isOn = (id: ModuleId) => !enabled || enabled.includes(id);
  const all = summarisePlatform(opportunities, currency);
  const s = enabled ? summarisePlatform(opportunities.filter((o) => all.ranked.some((r) => r.opportunity.id === o.id && isOn(r.moduleId))), currency) : all;
  const hygiene = hygieneOpportunities(opportunities).filter((o) => {
    const m = moduleForOpportunity(o);
    return !enabled || !m || enabled.includes(m.id);
  });
  return (
    <>
      <section className="stats" aria-label="Savings across modules">
        <div className="stat stat-hero">
          <div className="stat-label">Potential saving / month</div>
          <div className="stat-value" data-testid="platform-total">{money(s.potentialMonthlySaving, currency)}</div>
          <div className="muted small">across all modules</div>
        </div>
        {s.modules
          .filter((m) => m.status === "active" && isOn(m.id))
          .map((m) => (
            <div className="stat" key={m.id}>
              <div className="stat-label">{m.name}</div>
              <div className="stat-value">{money(m.potentialMonthlySaving, currency)}</div>
              <div className="muted small">{m.openCount} open</div>
            </div>
          ))}
      </section>

      <section className="panel">
        <h2 className="panel-title">Top savings across modules, ranked by monthly saving</h2>
        {s.ranked.length === 0 ? (
          <div className="empty-state" data-testid="no-savings">
            {enabled && enabled.length === 0 ? (
              "No modules set up yet. Set up AWS or LLM spend below to see savings."
            ) : hygiene.length > 0 ? (
              <>
                No savings found in your latest scans. {hygiene.length} low-priority hygiene item{hygiene.length === 1 ? "" : "s"} with a $0.00 estimated
                saving {hygiene.length === 1 ? "is" : "are"} listed under{" "}
                <Link href="/aws/opportunities?show=hygiene">Opportunities → Hygiene ($0)</Link>.
              </>
            ) : (
              "No open savings yet. Run a scan in a module to see savings; new idle, oversized or wasteful resources will be ranked here."
            )}
          </div>
        ) : (
          <ol className="opp-list">
            {s.ranked.slice(0, limit).map(({ moduleId, opportunity: o }, i) => (
              <li key={o.id}>
                <button type="button" className="opp-row" onClick={() => onOpen(o)}>
                  <span className="opp-rank" aria-hidden="true">{i + 1}</span>
                  <span className="opp-main">
                    <span className="opp-title">{o.recommendation.summary}</span>
                    <span className="opp-meta">
                      <span className="mono">{o.resource.id}</span> · {o.resource.region}
                    </span>
                    <span className="opp-chips">
                      <span className="chip module-chip">{getModule(moduleId)?.shortName}</span>
                      <span className="chip">{categoryLabel(o.analysis.category)}</span>
                    </span>
                  </span>
                  <span className="opp-money">
                    <strong>{savingText(o)}</strong>
                    <span className="muted small">/mo</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>

      <h2 className="section-title">Modules</h2>
      <div className="module-grid">
        {[...MODULES].sort((a, b) => Number(isOn(b.id) && b.status === "active") - Number(isOn(a.id) && a.status === "active")).map((m) => {
          const t = s.modules.find((x) => x.id === m.id);
          const soon = m.status === "coming-soon";
          if (soon) return null; // listed in the collapsed "Coming soon" section below
          if (!soon && !isOn(m.id)) {
            return (
              <article key={m.id} className="module-card setup-cta" data-testid={`module-${m.id}`}>
                <div className="module-card-head">
                  <span className="module-icon" aria-hidden="true">{m.icon}</span>
                  <h3>{m.name}</h3>
                  <span className="badge">Not set up</span>
                </div>
                <p className="muted small">{m.tagline}</p>
                <button type="button" className="button primary small" onClick={() => (onSetup ?? onModule)(m.id)}>
                  Set up {m.shortName}
                </button>
              </article>
            );
          }
          return (
            <article key={m.id} className={soon ? "module-card soon" : "module-card"} data-testid={`module-${m.id}`}>
              <div className="module-card-head">
                <span className="module-icon" aria-hidden="true">{m.icon}</span>
                <h3>{m.name}</h3>
                {soon && <span className="badge">Coming soon</span>}
              </div>
              <p className="muted small">{m.tagline}</p>
              {!soon && t && (
                <p className="small">
                  <strong>{money(t.potentialMonthlySaving, currency)}</strong>/mo · {t.openCount} open
                </p>
              )}
              {!soon && (
                <button type="button" className="button small" onClick={() => onModule(m.id)}>
                  Open {m.shortName}
                </button>
              )}
            </article>
          );
        })}
      </div>
      {MODULES.some((m) => m.status === "coming-soon") && (
        <details className="disclosure coming-soon">
          <summary>Coming soon: {MODULES.filter((m) => m.status === "coming-soon").map((m) => m.name).join(", ")}</summary>
          <div className="module-grid">
            {MODULES.filter((m) => m.status === "coming-soon").map((m) => (
              <article key={m.id} className="module-card soon" data-testid={`module-${m.id}`}>
                <div className="module-card-head">
                  <span className="module-icon" aria-hidden="true">{m.icon}</span>
                  <h3>{m.name}</h3>
                  <span className="badge">Coming soon</span>
                </div>
                <p className="muted small">{m.tagline}</p>
              </article>
            ))}
          </div>
        </details>
      )}
    </>
  );
}
