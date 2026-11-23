"use client";

import { useEffect, useState } from "react";
import { api } from "@/app/_components/admin/api";
import { LineChart } from "@/app/_components/product/CostChart";
import { money } from "@/app/_components/product/format";
import type { UnitCostResult, UnitMetric } from "@/lib/unit-costs/unit-costs";
import type { MetricConnectionOption } from "@/lib/plugins/ui-contract";
import { useLoadEffect } from "@/app/_components/product/hooks";
import { EeSlot, hasEeSlot } from "@/app/_components/plugins/EeSlot";

type Res = UnitCostResult & { metric: UnitMetric; source: string; warnings: string[]; demoPoints: boolean };
const last = (days: number) => {
  const n = new Date();
  const end = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
  return { start: new Date(end.getTime() - days * 86_400_000).toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
};
const unitMoney = (n: number, cur: string) => (Math.abs(n) >= 1 ? money(n, cur) : `${cur === "USD" ? "$" : `${cur} `}${n.toPrecision(3)}`);

const isRevenue = (m: UnitMetric | undefined) => m?.kind === "revenue";
const SYNC_LABEL: Partial<Record<UnitMetric["source"], string>> = { cloudwatch: "CloudWatch", datadog: "Datadog", metronome: "Metronome" };

/** Unit costs (cost ÷ count metric) and gross margin (revenue metric − allocated cost). */
export function UnitCostsView({ embedId }: { embedId?: string }) {
  const [metrics, setMetrics] = useState<UnitMetric[]>([]);
  const [sel, setSel] = useState(embedId ?? "");
  const [range, setRange] = useState(() => last(30));
  const [period, setPeriod] = useState<"daily" | "weekly" | "monthly">("daily");
  const [demo, setDemo] = useState(false);
  const [res, setRes] = useState<Res | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [n, setN] = useState({ name: "", unit: "", kind: "count" as "count" | "revenue", currency: "USD", source: "csv" as UnitMetric["source"], service: "", region: "us-east-1", namespace: "", metricName: "", dims: "", stat: "Sum", connectionId: "", query: "", rollup: "sum", measure: "revenue" as "revenue" | "usage", billableMetricId: "", customerIds: "" });
  const [conns, setConns] = useState<MetricConnectionOption[]>([]);
  const current = metrics.find((m) => m.id === sel);
  const [reload, setReload] = useState(0);

  const load = async () => {
    const r = await api<{ metrics: UnitMetric[] }>("/api/unit-metrics");
    setMetrics(r.metrics);
    if (!sel && r.metrics[0]) setSel(r.metrics[0].id);
  };
  useLoadEffect(() => load().catch((e: Error) => setMsg({ ok: false, text: e.message })), []);
  useEffect(() => {
    if (!sel || !metrics.length || isRevenue(metrics.find((m) => m.id === sel))) return;
    api<Res>(`/api/unit-costs?metric=${sel}&start=${range.start}&end=${range.end}${demo ? "&demo=1" : ""}`).then(setRes, (e: Error) => {
      setRes(null);
      setMsg({ ok: false, text: e.message });
    });
  }, [sel, range, demo, reload, metrics]);

  const create = async () => {
    setMsg(null);
    const body = {
      name: n.name,
      unit: n.unit || undefined,
      kind: n.kind,
      ...(n.kind === "revenue" ? { currency: n.currency.trim().toUpperCase() } : {}),
      source: n.source,
      datadog: n.source === "datadog" ? { connectionId: n.connectionId, query: n.query, rollup: n.rollup } : undefined,
      metronome:
        n.source === "metronome"
          ? { connectionId: n.connectionId, measure: n.kind === "revenue" ? "revenue" : "usage", ...(n.kind === "count" ? { billableMetricId: n.billableMetricId.trim() } : {}), customerIds: n.customerIds.split(",").map((x) => x.trim()).filter(Boolean) }
          : undefined,
      scope: { filters: n.service.trim() ? { service: n.service.split(",").map((s) => s.trim()).filter(Boolean) } : {} },
      cloudwatch: n.source === "cloudwatch" ? { region: n.region, namespace: n.namespace, metricName: n.metricName, stat: n.stat, dimensions: n.dims.split(",").map((s) => s.trim()).filter(Boolean).map((kv) => { const [name, ...v] = kv.split("="); return { name: name!.trim(), value: v.join("=").trim() }; }) } : undefined,
    };
    try {
      const r = await api<{ metric: UnitMetric }>("/api/unit-metrics", { method: "POST", body });
      await load();
      setSel(r.metric.id);
      setMsg({ ok: true, text: "Metric created. Add values by CSV or the API, or sync it from its source." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const upload = async (file: File) => {
    setMsg(null);
    const r = await fetch(`/api/unit-metrics/${sel}/points?mode=merge`, { method: "POST", headers: { "Content-Type": "text/csv" }, body: await file.text() });
    const j = (await r.json().catch(() => ({}))) as { received?: number; error?: string; detail?: string };
    setMsg(r.ok ? { ok: true, text: `Uploaded ${j.received} days.` } : { ok: false, text: j.detail ?? j.error ?? `Upload failed (${r.status})` });
    setReload((x) => x + 1);
  };
  const sync = async () => {
    setMsg(null);
    try {
      const r = await api<{ received: number; warnings?: string[] }>(`/api/unit-metrics/${sel}/sync?start=${range.start}&end=${range.end}`, { method: "POST" });
      setMsg({ ok: true, text: `Synced ${r.received} days from ${SYNC_LABEL[current?.source ?? "csv"] ?? "the source"}.${r.warnings?.length ? ` ${r.warnings.join(" ")}` : ""}` });
      setReload((x) => x + 1);
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const remove = async () => {
    if (!window.confirm("Delete this metric and its values?")) return;
    await api(`/api/unit-metrics/${sel}`, { method: "DELETE" }).catch((e: Error) => setMsg({ ok: false, text: e.message }));
    setSel("");
    setRes(null);
    await load();
  };

  const chart = res && (
    <>
      {res.source === "fixture" && <div className="demo-banner">Demo data{res.demoPoints ? " (cost and metric values)" : ""}.</div>}
      <div className="stats">
        <div className="stat stat-hero">
          <div className="stat-label">Cost per {res.unit}</div>
          <div className="stat-value">{res.total.unitCost === null ? "—" : unitMoney(res.total.unitCost, res.currency)}</div>
          <div className="muted small">{money(res.total.cost, res.currency)} ÷ {res.total.value.toLocaleString()} {res.unit}s</div>
        </div>
      </div>
      <LineChart points={res[period].map((p) => ({ x: p.period, y: p.unitCost }))} label={`${res.metric.name}: cost per ${res.unit}`} format={(v) => unitMoney(v, res.currency)} />
      {res.missingDays.length > 0 && <p className="small muted">{res.missingDays.length} day(s) have cost but no metric value and are left out.</p>}
    </>
  );
  if (embedId) {
    if (isRevenue(current)) return <EeSlot name="GrossMarginPanel" props={{ metricId: embedId, range, period: "daily", demo: false, embed: true, reload }} />;
    return chart ?? <p className="muted small">Loading…</p>;
  }

  return (
    <div className="page">
      <header className="page-head">
        <h1>Unit costs and gross margin</h1>
        <p className="muted">Cost per order, per active user, per request; and gross margin (revenue − allocated cost). Business metrics come from a CSV upload, the API, CloudWatch, a Datadog metrics query or Metronome.</p>
      </header>
      {msg && <div className={msg.ok ? "notice" : "notice error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
      <section className="panel cost-controls">
        <label className="field">
          <span className="field-label">Metric</span>
          <select value={sel} onChange={(e) => setSel(e.target.value)}>
            <option value="">Choose…</option>
            {metrics.map((m) => <option key={m.id} value={m.id}>{m.name}{m.kind === "revenue" ? ` (revenue, ${m.currency})` : ""}</option>)}
          </select>
        </label>
        <label className="field"><span className="field-label">From</span><input type="date" value={range.start} onChange={(e) => setRange({ ...range, start: e.target.value })} /></label>
        <label className="field"><span className="field-label">To (exclusive)</span><input type="date" value={range.end} onChange={(e) => setRange({ ...range, end: e.target.value })} /></label>
        <label className="field">
          <span className="field-label">Period</span>
          <select value={period} onChange={(e) => setPeriod(e.target.value as typeof period)}>
            <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
          </select>
        </label>
        <label className="small"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> Demo data</label>
      </section>
      {sel && (
        <section className="panel">
          {isRevenue(current) ? <EeSlot name="GrossMarginPanel" props={{ metricId: sel, range, period, demo, reload }} /> : chart ?? <p className="muted small">Loading…</p>}
          <div className="wizard-row">
            <label className="button">
              Upload CSV (date,value)
              <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
            </label>
            {current && SYNC_LABEL[current.source] && <button type="button" className="button" onClick={() => void sync()}>Sync from {SYNC_LABEL[current.source]}</button>}
            <button type="button" className="button danger" onClick={() => void remove()}>Delete metric</button>
          </div>
          <details>
            <summary className="small">Push values by API</summary>
            <pre className="mono small">{`curl -X POST "$SIGHTLINE_URL/api/unit-metrics/${sel}/points?mode=merge" \\
  -H "Authorization: Bearer $SIGHTLINE_API_SECRET" -H "Content-Type: application/json" \\
  -d '{"points":[{"date":"2026-10-14","value":1234}]}'`}</pre>
          </details>
        </section>
      )}
      <section className="panel" aria-label="New metric">
        <h2 className="panel-title">New business metric</h2>
        <div className="cost-controls">
          <label className="field"><span className="field-label">Name</span><input value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} placeholder="Orders" /></label>
          <label className="field">
            <span className="field-label">Kind</span>
            <select value={n.kind} onChange={(e) => setN({ ...n, kind: e.target.value as typeof n.kind })}>
              <option value="count">Count (cost per unit)</option><option value="revenue">Revenue (gross margin)</option>
            </select>
          </label>
          {n.kind === "revenue" ? (
            <label className="field"><span className="field-label">Currency (same as your costs)</span><input value={n.currency} maxLength={3} onChange={(e) => setN({ ...n, currency: e.target.value })} placeholder="USD" /></label>
          ) : (
            <label className="field"><span className="field-label">Unit (singular)</span><input value={n.unit} onChange={(e) => setN({ ...n, unit: e.target.value })} placeholder="order" /></label>
          )}
          <label className="field"><span className="field-label">Cost scope: services (blank = all)</span><input value={n.service} onChange={(e) => setN({ ...n, service: e.target.value })} placeholder="AmazonEC2, AmazonRDS" /></label>
          <label className="field">
            <span className="field-label">Source</span>
            <select value={n.source} onChange={(e) => setN({ ...n, source: e.target.value as UnitMetric["source"] })}>
              <option value="csv">CSV upload</option><option value="api">API</option><option value="cloudwatch">CloudWatch metric</option><option value="datadog">Datadog metrics query</option><option value="metronome">Metronome</option>
            </select>
          </label>
          {n.source === "cloudwatch" && (
            <>
              <label className="field"><span className="field-label">Region</span><input value={n.region} onChange={(e) => setN({ ...n, region: e.target.value })} /></label>
              <label className="field"><span className="field-label">Namespace</span><input value={n.namespace} onChange={(e) => setN({ ...n, namespace: e.target.value })} placeholder="AWS/ApplicationELB" /></label>
              <label className="field"><span className="field-label">Metric name</span><input value={n.metricName} onChange={(e) => setN({ ...n, metricName: e.target.value })} placeholder="RequestCount" /></label>
              <label className="field"><span className="field-label">Dimensions (name=value, …)</span><input value={n.dims} onChange={(e) => setN({ ...n, dims: e.target.value })} /></label>
              <label className="field">
                <span className="field-label">Statistic</span>
                <select value={n.stat} onChange={(e) => setN({ ...n, stat: e.target.value })}>
                  {["Sum", "Average", "Maximum", "Minimum", "SampleCount"].map((s) => <option key={s}>{s}</option>)}
                </select>
              </label>
            </>
          )}
          {(n.source === "datadog" || n.source === "metronome") && (
            <label className="field">
              <span className="field-label">Connection</span>
              <select value={n.connectionId} onChange={(e) => setN({ ...n, connectionId: e.target.value })}>
                <option value="">Choose…</option>
                {conns.filter((c) => c.kind === n.source).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          )}
          {n.source === "datadog" && (
            <>
              <label className="field"><span className="field-label">Metrics query (no .rollup)</span><input className="mono" value={n.query} onChange={(e) => setN({ ...n, query: e.target.value })} placeholder="sum:shop.orders.completed{env:prod}.as_count()" /></label>
              <label className="field">
                <span className="field-label">Daily rollup</span>
                <select value={n.rollup} onChange={(e) => setN({ ...n, rollup: e.target.value })}>{["sum", "avg", "max", "min"].map((r) => <option key={r}>{r}</option>)}</select>
              </label>
            </>
          )}
          {n.source === "metronome" && (
            <>
              {n.kind === "count" && <label className="field"><span className="field-label">Billable metric ID</span><input className="mono" value={n.billableMetricId} onChange={(e) => setN({ ...n, billableMetricId: e.target.value })} /></label>}
              <label className="field"><span className="field-label">Customer IDs (blank = all)</span><input className="mono" value={n.customerIds} onChange={(e) => setN({ ...n, customerIds: e.target.value })} /></label>
            </>
          )}
        </div>
        {n.source === "metronome" && <p className="small muted">{n.kind === "revenue" ? "Revenue: daily invoice breakdown totals across customers, in the metric's currency." : "Usage: daily totals of one billable metric."}</p>}
        <button type="button" className="button primary" onClick={() => void create()} disabled={!n.name.trim() || (n.kind === "count" ? !n.unit.trim() : !/^[A-Za-z]{3}$/.test(n.currency.trim()))}>Create metric</button>
      </section>
      {hasEeSlot("MetricConnectionsPanel") && <EeSlot name="MetricConnectionsPanel" props={{ onChange: setConns }} />}
    </div>
  );
}
