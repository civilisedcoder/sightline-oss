"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/app/_components/admin/api";
import { ShowbackView } from "@/app/_components/allocation/ShowbackView";
import { UnitCostsView } from "@/app/_components/allocation/UnitCostsView";
import type { AllocationPolicy } from "@/lib/allocation/showback";
import type { Dashboard, SavedReport, Widget } from "@/lib/reports/reports";
import type { UnitMetric } from "@/lib/unit-costs/unit-costs";
import { ReportResult } from "./ReportsView";
import { useLoadEffect, useRole } from "@/app/_components/product/hooks";
import { SharePanel } from "./SharePanel";

/** Dashboards: a named grid of saved reports, unit-cost charts and showback tables. */
export function DashboardsView() {
  const id = useSearchParams().get("id");
  const router = useRouter();
  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [opts, setOpts] = useState<{ reports: SavedReport[]; metrics: UnitMetric[]; policies: AllocationPolicy[] }>({ reports: [], metrics: [], policies: [] });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [name, setName] = useState("");
  const [add, setAdd] = useState("");
  const role = useRole();
  const load = async () => {
    const [d, r, m, p] = await Promise.all([
      api<{ dashboards: Dashboard[] }>("/api/dashboards"),
      api<{ reports: SavedReport[] }>("/api/reports"),
      api<{ metrics: UnitMetric[] }>("/api/unit-metrics"),
      api<{ policies: AllocationPolicy[] }>("/api/allocation"),
    ]);
    setDashboards(d.dashboards);
    setOpts({ reports: r.reports, metrics: m.metrics, policies: p.policies });
  };
  useLoadEffect(() => load().catch((e: Error) => setMsg({ ok: false, text: e.message })), []);
  const dash = dashboards.find((d) => d.id === id);

  const put = async (widgets: Widget[]) => {
    if (!dash) return;
    try {
      await api(`/api/dashboards/${dash.id}`, { method: "PUT", body: { name: dash.name, widgets } });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const create = async () => {
    try {
      const r = await api<{ dashboard: Dashboard }>("/api/dashboards", { method: "POST", body: { name, widgets: [] } });
      await load().catch(() => undefined);
      router.push(`/aws/dashboards?id=${r.dashboard.id}`);
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const title = (w: Widget) =>
    w.kind === "report" ? opts.reports.find((r) => r.id === w.reportId)?.name : w.kind === "unit-cost" ? opts.metrics.find((m) => m.id === w.metricId)?.name : opts.policies.find((p) => p.id === w.policyId)?.name;
  const parseAdd = (v: string): Widget | null => {
    const [k, i] = v.split(":");
    return k === "report" ? { kind: "report", reportId: i! } : k === "unit-cost" ? { kind: "unit-cost", metricId: i! } : k === "showback" ? { kind: "showback", policyId: i! } : null;
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>{dash ? dash.name : "Dashboards"}</h1>
        <p className="muted">Group saved reports, unit costs and showback on one page for a team or review.</p>
      </header>
      {msg && <div className={msg.ok ? "notice" : "notice error"} role="alert">{msg.text}</div>}
      {!id && (
        <section className="panel">
          <ul>{dashboards.map((d) => <li key={d.id}><a href={`/aws/dashboards?id=${d.id}`}>{d.name}</a> <span className="small muted">({d.widgets.length} widgets)</span></li>)}</ul>
          <div className="wizard-row">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Payments team monthly" aria-label="Dashboard name" />
            <button type="button" className="button primary" disabled={!name.trim()} onClick={() => void create()}>Create dashboard</button>
          </div>
        </section>
      )}
      {dash && (
        <>
          <section className="panel wizard-row">
            <select value={add} onChange={(e) => setAdd(e.target.value)} aria-label="Widget to add">
              <option value="">Add a widget…</option>
              <optgroup label="Reports">{opts.reports.map((r) => <option key={r.id} value={`report:${r.id}`}>{r.name}</option>)}</optgroup>
              <optgroup label="Unit costs">{opts.metrics.map((m) => <option key={m.id} value={`unit-cost:${m.id}`}>{m.name}</option>)}</optgroup>
              <optgroup label="Showback">{opts.policies.map((p) => <option key={p.id} value={`showback:${p.id}`}>{p.name}</option>)}</optgroup>
            </select>
            <button type="button" className="button" disabled={!add} onClick={() => { const w = parseAdd(add); if (w) void put([...dash.widgets, w]); setAdd(""); }}>Add</button>
            <a className="button" href={`/api/dashboards/${dash.id}/pdf`} download>Download PDF</a>
            <button type="button" className="button danger" onClick={() => { if (window.confirm("Delete this dashboard? Its share links stop working.")) void api(`/api/dashboards/${dash.id}`, { method: "DELETE" }).then(async () => { router.push("/aws/dashboards"); await load().catch(() => undefined); }); }}>Delete dashboard</button>
          </section>
          <div className="dashboard-grid">
            {dash.widgets.map((w, i) => (
              <section key={`${w.kind}-${i}`} className="panel">
                <div className="wizard-row">
                  <h2 className="panel-title">{title(w) ?? "Missing item"}</h2>
                  <button type="button" className="link-button small" onClick={() => void put(dash.widgets.filter((_, j) => j !== i))}>Remove</button>
                </div>
                {w.kind === "report" && <ReportResult id={w.reportId} compact />}
                {w.kind === "unit-cost" && <UnitCostsView embedId={w.metricId} />}
                {w.kind === "showback" && <ShowbackView embedId={w.policyId} />}
              </section>
            ))}
          </div>
          {!dash.widgets.length && <p className="muted small">Empty. Add a widget above.</p>}
          {role === "admin" && <SharePanel dashboardId={dash.id} />}
        </>
      )}
    </div>
  );
}
