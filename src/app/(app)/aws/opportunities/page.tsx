"use client";

import { PricesAsOf } from "@/app/_components/product/PricesAsOf";
import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchLatestScan, lastScannedLabel, postScan } from "@/app/_components/product/useLive";
import type { CostOpportunity, ScanResult } from "@/lib/scan-engine";
import { currencySymbol } from "@/lib/currency";
import { opportunitiesToCsv } from "@/lib/export/findings-export";
import { scopeResultToModule } from "@/lib/modules/scope";
import {
  ALL_ACCOUNTS,
  ALL_REGIONS,
  AccountFilter,
  RegionFilter,
  RegionScanInput,
  ScanRunPanel,
  ScopeSelect,
  accountDisplay,
  accountOptions,
  regionOptions,
  regionsInputToBody,
  type ScopeChoice,
} from "@/app/_components/scan-ui";
import { ExplainButton } from "@/app/_components/explain-panel";
import { OpportunityDrawer } from "@/app/_components/product/OpportunityDrawer";
import { confidenceBand } from "@/app/_components/product/format";
import { hygieneOpportunities, isZeroSaving } from "@/lib/scan-engine/savings-filter";
import { summariseByAccount, summariseByRegion } from "@/lib/scan-engine/cost-opportunity";

type SavingsFilter = "savings" | "hygiene" | "all";

function evidenceText(evidence: CostOpportunity["evidence"][number]): string {
  if (typeof evidence === "string") return evidence;
  return evidence.summary;
}

const confidenceLabel = confidenceBand;

export default function OpportunitiesPage() {
  const [result, setResult] = useState<ScanResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [initialised, setInitialised] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [regionsInput, setRegionsInput] = useState("");
  const [regionFilter, setRegionFilter] = useState(ALL_REGIONS);
  const [accountFilter, setAccountFilter] = useState(ALL_ACCOUNTS);
  const [scope, setScope] = useState<ScopeChoice>("");
  const [aiEnabled, setAiEnabled] = useState(false);
  const [selected, setSelected] = useState<CostOpportunity | null>(null);
  const [show, setShow] = useState<SavingsFilter>("savings");

  const runScan = useCallback(async (regionsValue: string = "", scopeValue: ScopeChoice = "") => {
    setLoading(true);
    setError(null);
    try {
      const data = await postScan({
        module: "aws",
        regions: regionsInputToBody(regionsValue),
        scope: scopeValue || undefined,
      });
      setResult(scopeResultToModule(data, "aws"));
      setRegionFilter(ALL_REGIONS);
      setAccountFilter(ALL_ACCOUNTS);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  // ?show=hygiene | all | savings (links from the overview empty state).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("show");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the URL once on mount (client only)
    if (q === "hygiene" || q === "all" || q === "savings") setShow(q);
  }, []);

  // Load the latest stored scan; AWS is only called when "Run scan" is clicked.
  useEffect(() => {
    void fetchLatestScan("module=aws")
      .then((d) => setResult(d.result ? scopeResultToModule(d.result, "aws") : null))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setInitialised(true));
  }, []);

  // AI layer is optional: only show "Explain" when a provider is configured.
  useEffect(() => {
    void fetch("/api/llm-config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { config?: { enabled?: boolean } } | null) => setAiEnabled(Boolean(d?.config?.enabled)))
      .catch(() => setAiEnabled(false));
  }, []);

  const allOpportunities = useMemo(
    () => result?.opportunities ?? [],
    [result]
  );
  const regionCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const o of allOpportunities) {
      counts[o.resource.region] = (counts[o.resource.region] ?? 0) + 1;
    }
    return counts;
  }, [allOpportunities]);
  const filterOptions = useMemo(
    () => regionOptions(result?.regions, Object.keys(regionCounts)),
    [result, regionCounts]
  );
  const accountCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const o of allOpportunities) {
      counts[o.resource.accountId] = (counts[o.resource.accountId] ?? 0) + 1;
    }
    return counts;
  }, [allOpportunities]);
  const accountFilterOptions = useMemo(
    () =>
      accountOptions(
        result?.accounts,
        allOpportunities.map((o) => ({
          accountId: o.resource.accountId,
          accountName: o.resource.accountName,
        }))
      ),
    [result, allOpportunities]
  );
  const showAccounts = accountFilterOptions.length > 1 || result?.scope === "organization";
  const opportunities = useMemo(
    () =>
      allOpportunities.filter(
        (o) =>
          (regionFilter === ALL_REGIONS || o.resource.region === regionFilter) &&
          (accountFilter === ALL_ACCOUNTS || o.resource.accountId === accountFilter) &&
          (show === "all" || (show === "hygiene" ? o.status === "open" && isZeroSaving(o) : !isZeroSaving(o)))
      ),
    [allOpportunities, regionFilter, accountFilter, show]
  );
  const filterLabel = [
    regionFilter !== ALL_REGIONS ? regionFilter : "",
    accountFilter !== ALL_ACCOUNTS ? accountFilter : "",
  ]
    .filter(Boolean)
    .join(" / ");

  function downloadCsv() {
    if (!result) return;
    const blob = new Blob([opportunitiesToCsv(opportunities)], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sightline-opportunities-${result.scannedAt.replace(/[:.]/g, "-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }
  const filteredSaving = useMemo(
    () =>
      opportunities
        .filter((o) => o.status === "open")
        .reduce((s, o) => s + o.economics.estimatedMonthlySaving, 0),
    [opportunities]
  );
  const summary = result?.costSummary;
  // Breakdowns follow the Show filter (savings / hygiene / all), recomputed from the listed opportunities.
  const byAccount = summariseByAccount(opportunities);
  const byRegion = summariseByRegion(opportunities);
  const currency = summary?.currency ?? "USD";
  const sym = currencySymbol(currency);

  return (
    <div className="page">
      <h1>Cost opportunities</h1>
      <p className="subtitle">
        Money-first FinOps view — ranked by estimated monthly saving. Security
        posture stays on <a href="/aws/findings">Findings</a>. Scans are read-only.
      </p>

      {result && (
        <p className="muted small last-scanned" data-testid="last-scanned">
          Last scanned <time dateTime={result.scannedAt}>{lastScannedLabel(result.scannedAt)}</time>
              <PricesAsOf pricing={result.pricing} />
        </p>
      )}

      <div className="toolbar">
        <RegionScanInput
          value={regionsInput}
          onChange={setRegionsInput}
          disabled={loading}
        />
        <ScopeSelect value={scope} onChange={setScope} disabled={loading} />
        <button
          type="button"
          onClick={() => void runScan(regionsInput, scope)}
          disabled={loading}
        >
          {loading ? "Scanning…" : "Run scan"}
        </button>
        {result && (
          <RegionFilter
            value={regionFilter}
            options={filterOptions}
            counts={regionCounts}
            onChange={setRegionFilter}
          />
        )}
        {result && showAccounts && (
          <AccountFilter
            value={accountFilter}
            options={accountFilterOptions}
            counts={accountCounts}
            onChange={setAccountFilter}
          />
        )}
        {result && (
          <label className="inline-field">
            <span>Show</span>
            <select value={show} onChange={(e) => setShow(e.target.value as SavingsFilter)} data-testid="savings-filter">
              <option value="savings">Savings (hide $0)</option>
              <option value="hygiene">Hygiene ($0) ({hygieneOpportunities(allOpportunities).length})</option>
              <option value="all">All</option>
            </select>
          </label>
        )}
        <button type="button" disabled={!result || loading} onClick={downloadCsv}>
          Download CSV
        </button>
        {result && (
          <span className="meta">
            mode={result.mode} · scope={result.scope ?? "account"} · credentialMode=
            {result.credentialMode} ·{" "}
            {result.scope === "organization"
              ? `accounts=${result.accounts?.length ?? 0}`
              : `account=${result.accountId}`}{" "}
            · regions={result.regions.join(", ")} · currency={currency} ·{" "}
            {opportunities.length} opportunit
            {opportunities.length === 1 ? "y" : "ies"}
            {filterLabel ? ` in ${filterLabel}` : ""} · scanned{" "}
            {new Date(result.scannedAt).toLocaleString("en-GB")}
          </span>
        )}
      </div>

      {result?.scanRun && <ScanRunPanel run={result.scanRun} sym={sym} />}

      {result?.billingWarning && (
        <div className="card" role="status">
          <strong>Billing:</strong> {result.billingWarning}
        </div>
      )}

      {summary && (
        <div className="money-grid" aria-label="Cost summary">
          <div className="card money-card">
            <div className="money-label">Monthly spend</div>
            <div className="money-value">
              {summary.monthlySpend !== undefined
                ? `${sym}${summary.monthlySpend.toFixed(2)}`
                : "—"}
            </div>
            <div className="meta">
              {summary.monthlySpend !== undefined
                ? "From Cost Explorer or fixture"
                : "Unknown (enable CE)"}
            </div>
          </div>
          <div className="card money-card money-saving">
            <div className="money-label">Potential saving / month</div>
            <div className="money-value">
              {sym}
              {summary.potentialMonthlySaving.toFixed(2)}
            </div>
            <div className="meta">
              Sum of open opportunities across{" "}
              {result?.scope === "organization"
                ? `${result.accounts?.length ?? 0} accounts × `
                : ""}
              {result?.regions.length ?? 0} region
              {result?.regions.length === 1 ? "" : "s"}
              {filterLabel ? ` · ${filterLabel}: ${sym}${filteredSaving.toFixed(2)}` : ""}
            </div>
          </div>
          <div className="card money-card">
            <div className="money-label">High-confidence / month</div>
            <div className="money-value">
              {sym}
              {summary.highConfidenceMonthlySaving.toFixed(2)}
            </div>
            <div className="meta">Confidence ≥ 75%</div>
          </div>
        </div>
      )}

      {summary && showAccounts && byAccount.length > 0 && (
        <div className="card table-wrap" aria-label="Savings by account">
          <table className="opp-table">
            <thead>
              <tr>
                <th>Account</th>
                <th>Opportunities</th>
                <th>Potential / mo</th>
                <th>High-confidence / mo</th>
                <th>Spend (MTD)</th>
              </tr>
            </thead>
            <tbody>
              {byAccount.map((a) => (
                <tr
                  key={a.accountId}
                  className={accountFilter === a.accountId ? "selected-row" : undefined}
                >
                  <td>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        setAccountFilter(
                          accountFilter === a.accountId ? ALL_ACCOUNTS : a.accountId
                        )
                      }
                    >
                      {accountDisplay(a.accountId, a.accountName)}
                    </button>
                  </td>
                  <td>{a.opportunityCount}</td>
                  <td className="money-cell">
                    {sym}
                    {a.potentialMonthlySaving.toFixed(2)}
                  </td>
                  <td className="money-cell">
                    {sym}
                    {a.highConfidenceMonthlySaving.toFixed(2)}
                  </td>
                  <td className="money-cell">
                    {a.monthlySpend !== undefined ? `${sym}${a.monthlySpend.toFixed(2)}` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {summary && byRegion.length > 0 && (
        <div className="card table-wrap" aria-label="Savings by region">
          <table className="opp-table">
            <thead>
              <tr>
                <th>Region</th>
                <th>Opportunities</th>
                <th>Potential / mo</th>
                <th>High-confidence / mo</th>
              </tr>
            </thead>
            <tbody>
              {byRegion.map((r) => (
                <tr
                  key={r.region}
                  className={regionFilter === r.region ? "selected-row" : undefined}
                >
                  <td>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        setRegionFilter(
                          regionFilter === r.region ? ALL_REGIONS : r.region
                        )
                      }
                    >
                      {r.region}
                    </button>
                  </td>
                  <td>{r.opportunityCount}</td>
                  <td className="money-cell">
                    {sym}
                    {r.potentialMonthlySaving.toFixed(2)}
                  </td>
                  <td className="money-cell">
                    {sym}
                    {r.highConfidenceMonthlySaving.toFixed(2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {error && (
        <div className="card" role="alert">
          <strong>Error:</strong> {error}
        </div>
      )}

      {initialised && !result && !loading && !error && (
        <div className="empty-state" data-testid="no-scan">
          <h2>No scans yet</h2>
          <p className="muted">Run a read-only scan to see opportunities. Results are stored and reloaded on every visit.</p>
          <button type="button" className="button primary" onClick={() => void runScan(regionsInput, scope)}>
            Run scan
          </button>
        </div>
      )}

      {result && !loading && opportunities.length === 0 && !error && (
        <div className="empty">
          {show === "savings" && hygieneOpportunities(allOpportunities).length > 0 && !filterLabel ? (
            <>
              No savings opportunities in this scan.{" "}
              <button type="button" className="link-button" onClick={() => setShow("hygiene")}>
                Show {hygieneOpportunities(allOpportunities).length} hygiene ($0) item{hygieneOpportunities(allOpportunities).length === 1 ? "" : "s"}
              </button>
            </>
          ) : (
            <>
              No cost opportunities
              {filterLabel ? ` in ${filterLabel}` : ""}
              {show === "hygiene" ? " with a $0.00 estimated saving" : ""} from this scan.
            </>
          )}
        </div>
      )}

      {opportunities.length > 0 && (
        <div className="card table-wrap">
          <table className="opp-table">
            <thead>
              <tr>
                <th>Saving / mo</th>
                <th>Resource</th>
                {showAccounts && <th>Account</th>}
                <th>Region</th>
                <th>Category</th>
                <th>Confidence</th>
                <th>Effort</th>
                <th>Risk</th>
                <th>Recommendation</th>
              </tr>
            </thead>
            <tbody>
              {opportunities.map((o) => (
                <tr key={o.id}>
                  <td className="money-cell">
                    <strong>
                      {o.economics.savingUnknown ? "Unknown" : `${currencySymbol(o.economics.currency)}${o.economics.estimatedMonthlySaving.toFixed(2)}`}
                    </strong>
                    <div className="meta">
                      of {currencySymbol(o.economics.currency)}
                      {o.economics.currentMonthlyCost.toFixed(2)} (
                      {o.economics.savingPercent}%)
                    </div>
                  </td>
                  <td>
                    <div>{o.resource.id}</div>
                    <div className="meta">{o.resource.type}</div>
                  </td>
                  {showAccounts && (
                    <td className="account-cell">
                      <div>{o.resource.accountName ?? o.resource.accountId}</div>
                      {o.resource.accountName && (
                        <div className="meta">{o.resource.accountId}</div>
                      )}
                    </td>
                  )}
                  <td>
                    <span className="badge region-badge">{o.resource.region}</span>
                  </td>
                  <td>
                    <span className={"badge pillar"}>{o.analysis.category}</span>
                  </td>
                  <td>
                    <span
                      className={`badge confidence-${confidenceLabel(o.analysis.confidence)}`}
                    >
                      {(o.analysis.confidence * 100).toFixed(0)}%{" "}
                      {confidenceLabel(o.analysis.confidence)}
                    </span>
                  </td>
                  <td>{o.analysis.effort}</td>
                  <td>{o.analysis.risk}</td>
                  <td className="recommendation-cell">
                    <div>{o.recommendation.summary}</div>
                    <div className="meta">
                      {evidenceText(o.evidence[0])}
                    </div>
                    {o.recommendation.implementation && (
                      <div className="meta">
                        <strong>Do:</strong> {o.recommendation.implementation}
                      </div>
                    )}
                    <div className="meta">
                      {o.checkId} · {o.status}
                    </div>
                    <button type="button" className="link-button" onClick={() => setSelected(o)}>
                      Details{aiEnabled ? " & Explain" : ""} →
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <OpportunityDrawer
        ticketable
        opportunity={selected}
        onClose={() => setSelected(null)}
        explain={selected && aiEnabled ? <ExplainButton opportunity={selected} /> : undefined}
      />
    </div>
  );
}
