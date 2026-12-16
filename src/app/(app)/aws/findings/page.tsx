"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { JiraButton } from "@/app/_components/product/JiraButton";
import { fetchLatestScan, lastScannedLabel, postScan } from "@/app/_components/product/useLive";
import type { Finding, ScanResult, Severity } from "@/lib/scan-engine";
import {
  countBySeverity,
  findingsToCsv,
  findingsToJsonExport,
  SEVERITY_ORDER,
} from "@/lib/export/findings-export";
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

function evidenceText(evidence: Finding["evidence"]): string {
  if (typeof evidence === "string") return evidence;
  return evidence.summary;
}

function downloadBlob(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function FindingsPage() {
  const [result, setResult] = useState<ScanResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [initialised, setInitialised] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [regionsInput, setRegionsInput] = useState("");
  const [regionFilter, setRegionFilter] = useState(ALL_REGIONS);
  const [accountFilter, setAccountFilter] = useState(ALL_ACCOUNTS);
  const [scope, setScope] = useState<ScopeChoice>("");

  const runScan = useCallback(async (regionsValue: string = "", scopeValue: ScopeChoice = "") => {
    setLoading(true);
    setError(null);
    try {
      const data = await postScan({
        module: "aws",
        regions: regionsInputToBody(regionsValue),
        scope: scopeValue || undefined,
      });
      setResult(data);
      setRegionFilter(ALL_REGIONS);
      setAccountFilter(ALL_ACCOUNTS);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  // Load the latest stored scan; AWS is only called when "Run scan" is clicked.
  useEffect(() => {
    void fetchLatestScan("module=aws")
      .then((d) => setResult(d.result))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setInitialised(true));
  }, []);

  const allFindings = useMemo(() => result?.findings ?? [], [result]);
  const regionCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const f of allFindings) counts[f.region] = (counts[f.region] ?? 0) + 1;
    return counts;
  }, [allFindings]);
  const filterOptions = useMemo(
    () => regionOptions(result?.regions, Object.keys(regionCounts)),
    [result, regionCounts]
  );
  const accountCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const f of allFindings) counts[f.accountId] = (counts[f.accountId] ?? 0) + 1;
    return counts;
  }, [allFindings]);
  const accountFilterOptions = useMemo(
    () =>
      accountOptions(
        result?.accounts,
        allFindings.map((f) => ({ accountId: f.accountId, accountName: f.accountName }))
      ),
    [result, allFindings]
  );
  const showAccounts = accountFilterOptions.length > 1 || result?.scope === "organization";
  const findings = useMemo(
    () =>
      allFindings.filter(
        (f) =>
          (regionFilter === ALL_REGIONS || f.region === regionFilter) &&
          (accountFilter === ALL_ACCOUNTS || f.accountId === accountFilter)
      ),
    [allFindings, regionFilter, accountFilter]
  );
  const filterLabel = [
    regionFilter !== ALL_REGIONS ? regionFilter : "",
    accountFilter !== ALL_ACCOUNTS ? accountFilter : "",
  ]
    .filter(Boolean)
    .join(" / ");
  const severityCounts = useMemo(
    () => countBySeverity(findings),
    [findings]
  );

  function exportClient(format: "json" | "csv") {
    if (!result) return;
    const stamp = result.scannedAt.replace(/[:.]/g, "-");
    if (format === "csv") {
      downloadBlob(
        `sightline-findings-${stamp}.csv`,
        findingsToCsv(findings),
        "text/csv;charset=utf-8"
      );
    } else {
      downloadBlob(
        `sightline-findings-${stamp}.json`,
        findingsToJsonExport({ ...result, findings }),
        "application/json"
      );
    }
  }

  async function exportServer(format: "json" | "csv") {
    setError(null);
    try {
      const params = new URLSearchParams({ format });
      if (scope) params.set("scope", scope);
      const regionsBody = regionsInputToBody(regionsInput);
      if (regionsBody) {
        params.set(
          "regions",
          Array.isArray(regionsBody) ? regionsBody.join(",") : regionsBody
        );
      }
      const res = await fetch(`/api/scan/export?${params.toString()}`);
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          detail?: string;
          error?: string;
        };
        throw new Error(
          data.detail ?? data.error ?? `Export failed (${res.status})`
        );
      }
      const blob = await res.blob();
      const cd = res.headers.get("Content-Disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(cd);
      const filename =
        match?.[1] ?? `sightline-findings.${format === "csv" ? "csv" : "json"}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="page">
      <h1>Findings</h1>
      <p className="subtitle">
        Security posture findings with fix guidance. For money-ranked FinOps
        savings see <a href="/aws/opportunities">Opportunities</a>. Scans are
        read-only.
      </p>

      {result && (
        <p className="muted small last-scanned" data-testid="last-scanned">
          Last scanned <time dateTime={result.scannedAt}>{lastScannedLabel(result.scannedAt)}</time>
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
        <button
          type="button"
          disabled={!result || loading}
          onClick={() => exportClient("json")}
        >
          Download JSON
        </button>
        <button
          type="button"
          disabled={!result || loading}
          onClick={() => exportClient("csv")}
        >
          Download CSV
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={() => void exportServer("json")}
          title="GET /api/scan/export?format=json"
        >
          Export API (JSON)
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={() => void exportServer("csv")}
          title="GET /api/scan/export?format=csv"
        >
          Export API (CSV)
        </button>
        {result && (
          <details className="scan-meta">
            <summary>Scan details</summary>
          <span className="meta">
            mode={result.mode} · scope={result.scope ?? "account"} · credentialMode=
            {result.credentialMode} ·{" "}
            {result.scope === "organization"
              ? `accounts=${result.accounts?.length ?? 0}`
              : `account=${result.accountId}`}
            {result.accountLabel ? ` (${result.accountLabel})` : ""} · regions=
            {result.regions.join(", ")} · {findings.length} finding
            {findings.length === 1 ? "" : "s"}
            {filterLabel ? ` in ${filterLabel}` : ""} · scanned{" "}
            {new Date(result.scannedAt).toLocaleString("en-GB")}
          </span>
          </details>
        )}
      </div>

      {result?.scanRun && <ScanRunPanel run={result.scanRun} opportunities={result.opportunities} />}

      {result && (
        <div className="card severity-summary" aria-label="Severity summary">
          <strong>Severity summary</strong>
          <div className="severity-row">
            {SEVERITY_ORDER.map((s: Severity) => (
              <span key={s} className={`badge severity-${s}`}>
                {s}: {severityCounts[s]}
              </span>
            ))}
          </div>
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
          <p className="muted">Run a read-only scan to see findings. Results are stored and reloaded on every visit.</p>
          <button type="button" className="button primary" onClick={() => void runScan(regionsInput, scope)}>
            Run scan
          </button>
        </div>
      )}

      {result && !loading && findings.length === 0 && !error && (
        <div className="empty">
          No findings
          {filterLabel ? ` in ${filterLabel}` : ""} returned from this scan.
        </div>
      )}

      {findings.map((f) => (
        <article key={f.id} className="card">
          <div className="card-header">
            <span className={`badge severity-${f.severity}`}>{f.severity}</span>
            <span className={"badge pillar"}>{f.pillar}</span>
            {showAccounts && (
              <span className="badge region-badge" title={f.accountId}>
                {f.accountName ?? f.accountId}
              </span>
            )}
            <span className="badge region-badge">{f.region}</span>
            <h2 className={"card-title"}>{f.title}</h2>
          </div>
          <p className="fix">
            <strong>Evidence:</strong> {evidenceText(f.evidence)}
          </p>
          <p className="fix">
            <strong>Fix:</strong> {f.fixGuidance}
            {" "}
            <JiraButton kind="finding" id={f.id} />
          </p>
          <p className="meta">
            {f.resourceType ? `${f.resourceType} · ` : ""}
            {f.resourceArn ? `${f.resourceArn} · ` : ""}
            {f.region} · {accountDisplay(f.accountId, f.accountName)} · {f.checkId} ·{" "}
            {f.status}
          </p>
        </article>
      ))}
    </div>
  );
}
