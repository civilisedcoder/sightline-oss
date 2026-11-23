"use client";

import { useState } from "react";
import type { CostAnomaly } from "@/lib/anomalies/detector";
import type { AnomalyResult } from "@/lib/anomalies/service";
import { money } from "./format";
import { useJson } from "./useJson";

const GROUPS = [
  ["service", "Service"],
  ["account", "Account"],
  ["region", "Region"],
  ["usage_type", "Usage type"],
  ["tag", "Tag"],
] as const;

function AnomalyRow({ a }: { a: CostAnomaly }) {
  return (
    <tr>
      <td>
        <span className={`badge sev-${a.severity}`}>{a.severity}</span>
      </td>
      <td className="mono">{a.endDate && a.endDate !== a.date ? `${a.date} → ${a.endDate}` : a.date}</td>
      <td className="mono">{a.group}</td>
      <td className="num">{money(a.actual, a.currency)}</td>
      <td className="num">{money(a.expected, a.currency)}</td>
      <td className="num">+{money(a.impact, a.currency)}</td>
      <td className="small">
        {a.explanation}
        {a.drivers.length > 0 && (
          <ul className="small muted">
            {a.drivers.map((d) => (
              <li key={d.group}>
                <span className="mono">{d.group}</span>: +{money(d.delta, a.currency)}
              </li>
            ))}
          </ul>
        )}
      </td>
    </tr>
  );
}

function Table({ rows, empty }: { rows: CostAnomaly[]; empty: string }) {
  if (!rows.length) return <p className="muted small">{empty}</p>;
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th scope="col">Severity</th>
          <th scope="col">Date</th>
          <th scope="col">Group</th>
          <th scope="col" className="num">Actual</th>
          <th scope="col" className="num">Expected</th>
          <th scope="col" className="num">Impact</th>
          <th scope="col">Why</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((a) => (
          <AnomalyRow key={a.id} a={a} />
        ))}
      </tbody>
    </table>
  );
}

/** Cost anomalies: Sightline's rolling-baseline detector plus AWS Cost Anomaly Detection. */
export function AnomaliesView() {
  const [groupBy, setGroupBy] = useState("service");
  const [tagKey, setTagKey] = useState("team");
  const [z, setZ] = useState("3");
  const [pct, setPct] = useState("30");
  const [minImpact, setMinImpact] = useState("5");
  const [seasonality, setSeasonality] = useState("auto");
  const [demo, setDemo] = useState(false);
  const p = new URLSearchParams({ groupBy, z, pct, minImpact, seasonality });
  if (groupBy === "tag") p.set("tagKey", tagKey);
  if (demo) p.set("demo", "1");
  const { data, error, loading } = useJson<AnomalyResult>(`/api/aws/anomalies?${p}`);

  return (
    <div className="page">
      <header className="page-head">
        <h1>Anomalies</h1>
        <p className="muted">
          Daily cost compared with a rolling {data?.options.baselineDays ?? 14}-day baseline. A day is flagged when it is both a statistical outlier (z-score) and a material jump (percentage and amount). Drivers come from a second, finer-grained query.
        </p>
      </header>
      <div className="panel cost-controls" aria-label="Detector settings">
        <label className="field">
          <span className="field-label">Group by</span>
          <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
            {GROUPS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        {groupBy === "tag" && (
          <label className="field">
            <span className="field-label">Tag key</span>
            <input value={tagKey} onChange={(e) => setTagKey(e.target.value)} />
          </label>
        )}
        <label className="field">
          <span className="field-label">z-score ≥</span>
          <input type="number" min="1" max="10" step="0.5" value={z} onChange={(e) => setZ(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">Increase ≥ (%)</span>
          <input type="number" min="0" max="1000" value={pct} onChange={(e) => setPct(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">Impact ≥ (per day)</span>
          <input type="number" min="0" value={minImpact} onChange={(e) => setMinImpact(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">Weekly pattern</span>
          <select value={seasonality} onChange={(e) => setSeasonality(e.target.value)}>
            <option value="auto">Auto (same-weekday baseline when spend has a weekly pattern)</option>
            <option value="weekly">Always compare with the same weekday</option>
            <option value="none">Ignore (plain rolling mean)</option>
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
          {data.source === "fixture" && <div className="demo-banner">Demo data: fixture cost rows with two injected incidents, not your account.</div>}
          {data.warnings.filter((w) => !w.startsWith("Demo data")).map((w) => (
            <div key={w} className="notice warn" role="note">
              {w}
            </div>
          ))}
          <section className="panel">
            <h2 className="panel-title">Detected by Sightline ({data.sightline.length})</h2>
            <p className="muted small">
              {data.window.start} to {data.window.end} · source {data.source}
            </p>
            <Table rows={data.sightline} empty="No anomalies with these thresholds." />
          </section>
          <section className="panel">
            <h2 className="panel-title">AWS Cost Anomaly Detection ({data.aws.length})</h2>
            {data.awsStatus === "unavailable" ? (
              <p className="muted small">Not readable: grant ce:GetAnomalies to the Sightline role, or create a cost monitor in AWS (free).</p>
            ) : (
              <Table rows={data.aws} empty="AWS reported no anomalies in this window." />
            )}
          </section>
        </>
      )}
    </div>
  );
}
