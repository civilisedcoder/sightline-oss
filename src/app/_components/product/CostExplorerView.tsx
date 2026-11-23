"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CurSetupCard } from "@/app/_components/setup/CurSetupCard";
import { COST_DIMENSIONS, GROUP_SEP, type CostDimension, type CostMetric, type CostQueryResult } from "@/lib/cost-data/types";
import { StackedChart } from "./CostChart";
import { money } from "./format";
import { SaveReportDialog } from "./SaveReportDialog";
import { useLoadEffect } from "@/app/_components/product/hooks";
import { filtersToExpression } from "@/lib/filter-lang";

export const DIM_LABEL: Record<CostDimension, string> = {
  service: "Service",
  account: "Account",
  region: "Region",
  usage_type: "Usage type",
  resource_id: "Resource ID",
  tag: "Tag",
  vtag: "Virtual tag",
  provider: "Provider",
  ai_model: "AI model",
  ai_developer: "AI developer",
  ai_team: "AI team",
  ai_app: "AI app",
  ai_source: "AI usage source",
};
export const METRIC_LABEL: Record<CostMetric, string> = {
  unblended: "Unblended",
  net_unblended: "Net unblended (after discounts)",
  amortized: "Amortized (RI/SP spread over usage)",
  net_amortized: "Net amortized",
};
const SOURCE_LABEL = { cur: "CUR 2.0 (Athena)", "cost-explorer": "Cost Explorer", fixture: "Demo data", custom: "Custom providers", ai: "AI spend (LLM usage)" } as const;

function isoDay(d: Date) {
  return d.toISOString().slice(0, 10);
}
function initialRange() {
  const now = new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return { start: isoDay(new Date(end.getTime() - 30 * 86_400_000)), end: isoDay(end) };
}

interface Controls {
  start: string;
  end: string;
  groupBy: CostDimension;
  groupBy2: CostDimension | "";
  tagKey: string;
  vtag: string;
  metric: CostMetric;
  filterDim: CostDimension;
  filterValues: string;
  /** Filter expression (Sightline filter language, VQL-compatible), sent as filter=. */
  expr: string;
  demo: boolean;
}

/** Query string for the view (no dates: those come from the range). */
export function viewParams(c: Omit<Controls, "start" | "end" | "demo">): URLSearchParams {
  const p = new URLSearchParams({ groupBy: c.groupBy, metric: c.metric, limit: "10" });
  if (c.groupBy2) p.set("groupBy2", c.groupBy2);
  if (c.tagKey.trim()) p.set("tagKey", c.tagKey.trim());
  if (c.vtag) p.set("vtag", c.vtag);
  if (c.filterValues.trim()) p.set(`filter.${c.filterDim}`, c.filterValues.trim());
  if (c.expr.trim()) p.set("filter", c.expr.trim());
  return p;
}

/** The whole view filter (dropdown + expression) as one expression, for display and copy. */
export function viewFilterText(c: Pick<Controls, "filterDim" | "filterValues" | "tagKey" | "vtag" | "expr">): string {
  const vals = c.filterValues.split(",").map((v) => v.trim()).filter(Boolean);
  const classic = vals.length ? filtersToExpression({ [c.filterDim]: vals }, { tagKey: c.tagKey.trim() || undefined, vtagId: c.vtag || undefined }) : "";
  const expr = c.expr.trim();
  return classic && expr ? `${classic} AND (${expr})` : classic || expr;
}

function toParams(c: Controls): URLSearchParams {
  const p = viewParams(c);
  p.set("start", c.start);
  p.set("end", c.end);
  if (c.demo) p.set("demo", "1");
  return p;
}

/** Controls from a saved report's params (used by "Open in explorer"). */
function fromParams(sp: URLSearchParams, base: Controls): Controls {
  const dim = (v: string | null, d: CostDimension) => ((COST_DIMENSIONS as readonly string[]).includes(v ?? "") ? (v as CostDimension) : d);
  const filterKey = [...sp.keys()].find((k) => k.startsWith("filter."));
  return {
    ...base,
    start: sp.get("start") ?? base.start,
    end: sp.get("end") ?? base.end,
    groupBy: dim(sp.get("groupBy"), base.groupBy),
    groupBy2: sp.get("groupBy2") ? dim(sp.get("groupBy2"), "service") : "",
    tagKey: sp.get("tagKey") ?? "",
    vtag: sp.get("vtag") ?? "",
    metric: (["unblended", "net_unblended", "amortized", "net_amortized"].includes(sp.get("metric") ?? "") ? sp.get("metric") : "unblended") as CostMetric,
    filterDim: filterKey ? dim(filterKey.slice(7), "service") : base.filterDim,
    filterValues: filterKey ? sp.get(filterKey) ?? "" : "",
    expr: sp.get("filter") ?? "",
    demo: sp.get("demo") === "1",
  };
}

/** AWS cost explorer: two group-bys, virtual tags, four cost metrics, filters, chart, table, CSV, save as report. */
export function CostExplorerView() {
  const sp = useSearchParams();
  const [c, setC] = useState<Controls>(() =>
    fromParams(sp, { ...initialRange(), groupBy: "service", groupBy2: "", tagKey: "", vtag: "", metric: "unblended", filterDim: "service", filterValues: "", expr: "", demo: false })
  );
  const [applied, setApplied] = useState<Controls>(c);
  const [result, setResult] = useState<CostQueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [vtags, setVtags] = useState<{ id: string; key: string }[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/virtual-tags", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { virtualTags: [] }))
      .then((d: { virtualTags: { id: string; key: string }[] }) => setVtags(d.virtualTags))
      .catch(() => setVtags([]));
  }, []);

  const load = useCallback(async (ctl: Controls) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/aws/costs?${toParams(ctl)}`, { cache: "no-store" });
      const data = (await res.json()) as CostQueryResult & { error?: string };
      if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
      setResult(data);
    } catch (e) {
      setResult(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useLoadEffect(() => load(applied), [applied, load]);

  const apply = (patch: Partial<Controls> = {}) => {
    const next = { ...c, ...patch };
    setC(next);
    setApplied(next);
  };
  const csvHref = useMemo(() => `/api/aws/costs?${toParams(applied)}&format=csv`, [applied]);
  const days = result?.dates.length ?? 0;
  const usesDim = (d: CostDimension) => c.groupBy === d || c.groupBy2 === d || (c.filterDim === d && c.filterValues.trim() !== "");
  const needsTag = usesDim("tag");
  const needsVtag = usesDim("vtag");
  const vtagName = (id?: string) => vtags.find((v) => v.id === id)?.key ?? "virtual tag";
  const dimTitle = (d: CostDimension, r: CostQueryResult) => (d === "tag" ? `tag "${r.query.tagKey}"` : d === "vtag" ? `"${vtagName(r.query.vtagId)}"` : DIM_LABEL[d].toLowerCase());
  const groupTitle = result ? [result.query.groupBy, ...(result.query.groupBy2 ? [result.query.groupBy2] : [])].map((d) => dimTitle(d, result)).join(" and ") : "";

  return (
    <div className="page">
      <header className="page-head row">
        <div>
          <h1>Cost explorer</h1>
          <p className="muted">Daily AWS cost, plus any custom providers you have imported (Custom providers module), by service, account, region, usage type, resource, tag, virtual tag or provider, up to two at once. Read-only queries; your billing data stays in your account.</p>
        </div>
        <div className="wizard-row">
          <button type="button" className="button" onClick={() => setSaving(true)}>
            Save as report
          </button>
          <a className="button" href={csvHref} download>
            Export CSV
          </a>
        </div>
      </header>
      {saving && <SaveReportDialog params={viewParams(applied).toString()} onClose={() => setSaving(false)} />}

      <form
        className="panel cost-controls"
        aria-label="Cost query"
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        <label className="field">
          <span className="field-label">From</span>
          <input type="date" value={c.start} max={c.end} onChange={(e) => setC({ ...c, start: e.target.value })} />
        </label>
        <label className="field">
          <span className="field-label">To (exclusive)</span>
          <input type="date" value={c.end} min={c.start} onChange={(e) => setC({ ...c, end: e.target.value })} />
        </label>
        <label className="field">
          <span className="field-label">Group by</span>
          <select value={c.groupBy} onChange={(e) => setC({ ...c, groupBy: e.target.value as CostDimension, groupBy2: c.groupBy2 === e.target.value ? "" : c.groupBy2 })}>
            {COST_DIMENSIONS.map((d) => (
              <option key={d} value={d}>
                {DIM_LABEL[d]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Then by (optional)</span>
          <select value={c.groupBy2} onChange={(e) => setC({ ...c, groupBy2: e.target.value as CostDimension | "" })}>
            <option value="">None</option>
            {COST_DIMENSIONS.filter((d) => d !== c.groupBy).map((d) => (
              <option key={d} value={d}>
                {DIM_LABEL[d]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Tag key{needsTag ? "" : " (for tag grouping)"}</span>
          <input value={c.tagKey} placeholder="team" onChange={(e) => setC({ ...c, tagKey: e.target.value })} aria-invalid={needsTag && !c.tagKey.trim()} />
        </label>
        <label className="field">
          <span className="field-label">Virtual tag{needsVtag ? "" : " (for virtual tag grouping)"}</span>
          <select value={c.vtag} onChange={(e) => setC({ ...c, vtag: e.target.value })} aria-invalid={needsVtag && !c.vtag}>
            <option value="">{vtags.length ? "Choose…" : "None defined yet"}</option>
            {vtags.map((v) => (
              <option key={v.id} value={v.id}>
                {v.key}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Filter</span>
          <select value={c.filterDim} onChange={(e) => setC({ ...c, filterDim: e.target.value as CostDimension })}>
            {COST_DIMENSIONS.map((d) => (
              <option key={d} value={d}>
                {DIM_LABEL[d]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Values (comma-separated)</span>
          <input value={c.filterValues} placeholder="AmazonEC2, AmazonRDS" onChange={(e) => setC({ ...c, filterValues: e.target.value })} />
        </label>
        <label className="field" style={{ gridColumn: "1 / -1" }}>
          <span className="field-label">
            Filter expression <span className="muted small">(optional, VQL-style; ANDed with the filter above. <Link href="/docs/filter-language">Syntax</Link>)</span>
          </span>
          <input
            value={c.expr}
            spellCheck={false}
            style={{ maxWidth: "none", fontFamily: "var(--mono, monospace)" }}
            placeholder="costs.service IN ('AmazonEC2', 'AmazonRDS') AND (tags.team = 'payments' OR costs.region LIKE 'eu-%')"
            onChange={(e) => setC({ ...c, expr: e.target.value })}
            aria-label="Filter expression"
          />
        </label>
        <label className="field">
          <span className="field-label">Cost</span>
          <select value={c.metric} onChange={(e) => setC({ ...c, metric: e.target.value as CostMetric })}>
            {(Object.keys(METRIC_LABEL) as CostMetric[]).map((m) => (
              <option key={m} value={m}>
                {METRIC_LABEL[m]}
              </option>
            ))}
          </select>
        </label>
        <div className="wizard-row">
          <button type="submit" className="button primary" disabled={loading}>
            {loading ? "Loading…" : "Apply"}
          </button>
          <label className="small">
            <input type="checkbox" checked={c.demo} onChange={(e) => apply({ demo: e.target.checked })} /> Demo data
          </label>
        </div>
      </form>

      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {result && (
        <>
          {result.source === "fixture" && <div className="demo-banner">Demo data: fixture CUR rows, not your account.</div>}
          {viewFilterText(applied) && (
            <p className="small muted">
              Filter: <code>{viewFilterText(applied)}</code>
            </p>
          )}
          {result.warnings.filter((w) => !w.startsWith("Demo data")).map((w) => (
            <div key={w} className="notice warn" role="note">
              {w}
            </div>
          ))}
          <section className="stats" aria-label="Totals">
            <div className="stat stat-hero">
              <div className="stat-label">Total ({days} days)</div>
              <div className="stat-value">{money(result.total, result.currency)}</div>
              <div className="muted small">{METRIC_LABEL[result.query.metric]}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Daily average</div>
              <div className="stat-value">{money(days ? result.total / days : 0, result.currency)}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Source</div>
              <div className="stat-value small">{SOURCE_LABEL[result.source]}</div>
              {result.bytesScanned !== undefined && <div className="muted small">{(result.bytesScanned / 1e6).toFixed(2)} MB scanned</div>}
              {result.customProviders?.length ? <div className="muted small">+ imported: {result.customProviders.join(", ")}</div> : null}
              {result.aiSpend?.providers.length ? (
                <div className="muted small">
                  + AI spend {money(result.aiSpend.total, result.currency)}: {result.aiSpend.providers.join(", ")} (<a href="/llm/reconciliation">reconciled</a>)
                </div>
              ) : null}
            </div>
          </section>
          <section className="panel">
            <h2 className="panel-title">Daily cost by {groupTitle}</h2>
            {result.rows.length ? <StackedChart r={result} label={groupTitle} /> : <p className="muted small">No cost in this range.</p>}
          </section>
          <section className="panel">
            <h2 className="panel-title">Breakdown</h2>
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">{DIM_LABEL[result.query.groupBy]}</th>
                  {result.query.groupBy2 && <th scope="col">{DIM_LABEL[result.query.groupBy2]}</th>}
                  <th scope="col" className="num">Cost</th>
                  <th scope="col" className="num">Share</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {result.groups.map((g) => {
                  const [g1, g2] = result.query.groupBy2 ? (g.group.includes(GROUP_SEP) ? g.group.split(GROUP_SEP) : [g.group, ""]) : [g.group];
                  const canDrill = !result.query.groupBy2 && g.group !== "Other" && g.group !== "(none)" && result.query.groupBy !== "tag";
                  return (
                    <tr key={g.group}>
                      <td className="mono">{g1}</td>
                      {result.query.groupBy2 && <td className="mono">{g2}</td>}
                      <td className="num">{money(g.total, result.currency)}</td>
                      <td className="num">{result.total ? `${((g.total / result.total) * 100).toFixed(1)}%` : "—"}</td>
                      <td>
                        {canDrill && (
                          <button type="button" className="link-button small" onClick={() => apply({ filterDim: result.query.groupBy, filterValues: g.group, groupBy: result.query.groupBy === "service" ? "usage_type" : "service" })}>
                            Drill down
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        </>
      )}
      {!result && !error && <div className="empty-state">Loading…</div>}
      {result && result.source !== "cur" && <CurSetupCard compact={false} onSaved={() => void load(applied)} />}
    </div>
  );
}
