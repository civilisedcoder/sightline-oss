"use client";

import { useState, type ReactNode } from "react";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import type { ScanResult } from "@/lib/scan-engine/types";
import { Bars } from "./Bars";
import { FindingsList } from "./FindingsList";
import { OpportunityDrawer } from "./OpportunityDrawer";
import { OpportunityList } from "./OpportunityList";
import { categoryLabel, money, sumBy } from "./format";
import { realisedTotals } from "@/lib/scan-engine/realised-core";
import { summariseByAccount, summariseByRegion } from "@/lib/scan-engine/cost-opportunity";
import { hygieneOpportunities, savingsOpportunities } from "@/lib/scan-engine/savings-filter";

type Tab = "cost" | "security" | "reliability";

/**
 * Money-first dashboard. Pure view over a ScanResult — used by the landing
 * page and /demo (fixture data) and by /app (live scan).
 */
export function DashboardView({
  result,
  explainFor,
  ticketable,
  compact = false,
  onViewAll,
}: {
  result: ScanResult;
  explainFor?: (o: CostOpportunity) => ReactNode;
  ticketable?: boolean;
  compact?: boolean;
  onViewAll?: () => void;
}) {
  const [tab, setTab] = useState<Tab>("cost");
  const [open, setOpen] = useState<CostOpportunity | null>(null);
  const summary = result.costSummary;
  const currency = summary?.currency ?? result.opportunities[0]?.economics.currency ?? "USD";
  const openOpps = savingsOpportunities(result.opportunities);
  const hygieneCount = hygieneOpportunities(result.opportunities).length;
  const monthly = summary?.potentialMonthlySaving ?? openOpps.reduce((s, o) => s + o.economics.estimatedMonthlySaving, 0);
  const security = result.findings.filter((f) => f.pillar === "security");
  const reliability = result.findings.filter((f) => f.pillar === "reliability");
  const accounts = result.accounts?.length ?? 1;
  // Recompute the account/region breakdowns from the opportunities so $0 hygiene
  // items are excluded even for scans stored before this change.
  const breakdown = summary ? { byAccount: summariseByAccount(openOpps), byRegion: summariseByRegion(openOpps) } : null;
  const realised = summary?.realised ?? realisedTotals(result.opportunities);
  const realisedPct = realised.predictedMonthlySaving > 0 ? Math.round((realised.realisedMonthlySaving / realised.predictedMonthlySaving) * 100) : 0;

  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: "cost", label: "Cost", count: openOpps.length },
    { id: "security", label: "Security", count: security.length },
    { id: "reliability", label: "Reliability", count: reliability.length },
  ];

  return (
    <div className="dashboard">
      <div className="stats">
        <div className="stat stat-hero">
          <div className="stat-label">Potential saving / month</div>
          <div className="stat-value saving">{money(monthly, currency)}</div>
          <div className="muted small">{money(monthly * 12, currency)} a year</div>
        </div>
        <div className="stat">
          <div className="stat-label">High-confidence / month</div>
          <div className="stat-value">{money(summary?.highConfidenceMonthlySaving, currency)}</div>
          <div className="muted small">confidence ≥ 75%</div>
        </div>
        <div className="stat">
          <div className="stat-label">Monthly spend</div>
          <div className="stat-value">{money(summary?.monthlySpend, currency)}</div>
          <div className="muted small">Cost Explorer, month to date</div>
        </div>
        <div className="stat" data-testid="realised-tile">
          <div className="stat-label">Realised / month</div>
          <div className="stat-value saving">{realised.count ? money(realised.realisedMonthlySaving, currency) : "–"}</div>
          <div className="muted small">
            {realised.count
              ? `${realisedPct}% of ${money(realised.predictedMonthlySaving, currency)} predicted · ${realised.count} verified change${realised.count === 1 ? "" : "s"}`
              : "No IaC change verified in billing data yet"}
          </div>
        </div>
        <div className="stat">
          <div className="stat-label">Coverage</div>
          <div className="stat-value">
            {accounts} × {result.regions.length}
          </div>
          <div className="muted small">
            account{accounts === 1 ? "" : "s"} × region{result.regions.length === 1 ? "" : "s"}
          </div>
        </div>
      </div>

      <div className="tabs" role="tablist" aria-label="Pillars">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`panel-${t.id}`}
            className={tab === t.id ? "tab active" : "tab"}
            onClick={() => setTab(t.id)}
          >
            {t.label} <span className="tab-count">{t.count}</span>
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === "cost" && (
          <>
            {!compact && (
              <div className="grid-3">
                <Bars
                  title="By category"
                  currency={currency}
                  rows={sumBy(openOpps, (o) => categoryLabel(o.analysis.category), (o) => o.economics.estimatedMonthlySaving)}
                />
                <Bars
                  title="By account"
                  currency={currency}
                  rows={((breakdown ?? summary)?.byAccount ?? []).map((a) => ({
                    label: a.accountName ?? a.accountId,
                    sublabel: `${a.opportunityCount}`,
                    total: a.potentialMonthlySaving,
                  }))}
                />
                <Bars
                  title="By region"
                  currency={currency}
                  rows={((breakdown ?? summary)?.byRegion ?? []).map((r) => ({
                    label: r.region,
                    sublabel: `${r.opportunityCount}`,
                    total: r.potentialMonthlySaving,
                  }))}
                />
              </div>
            )}
            <section className="panel">
              <div className="panel-head">
                <h3 className="panel-title">Top opportunities, ranked by monthly saving</h3>
                {onViewAll && (
                  <button type="button" className="link-button" onClick={onViewAll}>
                    View all →
                  </button>
                )}
              </div>
              {openOpps.length === 0 && hygieneCount > 0 ? (
                <div className="empty-state" data-testid="no-savings">
                  No savings in this scan. {hygieneCount} low-priority hygiene item{hygieneCount === 1 ? "" : "s"} with a $0.00 estimated saving{" "}
                  {hygieneCount === 1 ? "is" : "are"} under <a href="/aws/opportunities?show=hygiene">Opportunities → Hygiene ($0)</a>.
                </div>
              ) : (
                <OpportunityList items={openOpps} onOpen={setOpen} limit={compact ? 4 : 6} />
              )}
            </section>
          </>
        )}
        {tab === "security" && (
          <section className="panel">
            <FindingsList ticketable={ticketable} findings={security} empty="No security findings in this scan." />
          </section>
        )}
        {tab === "reliability" && (
          <section className="panel">
            <FindingsList
              ticketable={ticketable}
              findings={reliability}
              empty="No reliability checks yet. Reliability analysis (backups, multi-AZ, quotas) is on the roadmap."
            />
          </section>
        )}
      </div>

      <OpportunityDrawer ticketable={ticketable} opportunity={open} onClose={() => setOpen(null)} explain={open && explainFor ? explainFor(open) : undefined} />
    </div>
  );
}
