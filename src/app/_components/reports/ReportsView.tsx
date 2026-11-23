"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api } from "@/app/_components/admin/api";
import { StackedChart } from "@/app/_components/product/CostChart";
import { money } from "@/app/_components/product/format";
import type { CostQueryResult } from "@/lib/cost-data/types";
import { groupByFolder, reportFilterText, type ReportRange, type ReportSchedule, type SavedReport } from "@/lib/reports/reports";
import type { ReportForecast } from "@/lib/reports/forecast";
import type { ReportAnnotation } from "@/lib/reports/annotations";
import { fetchRole, useKeyedFetch, useLoadEffect, useRole } from "@/app/_components/product/hooks";

const RANGE_LABEL = (r: ReportRange) => (r.kind === "last-days" ? `Last ${r.days} days` : r.kind === "month-to-date" ? "Month to date" : r.kind === "last-month" ? "Last month" : `${r.start} to ${r.end}`);
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const canEdit = (role: string | null | undefined) => role === "admin" || role === "editor";

type RunResponse = { report: SavedReport; result: CostQueryResult; forecast?: ReportForecast; annotations?: ReportAnnotation[] };

/** Month-end forecast summary with its method on demand. */
function ForecastSummary({ f }: { f: ReportForecast }) {
  if (!f.available) return <p className="small muted">Forecast: {f.reason}</p>;
  return (
    <div className="small" aria-label="Month-end forecast">
      <strong>Month-end forecast ({f.month}): {money(f.monthEnd, f.currency)}</strong>{" "}
      <span className="muted">
        80% range {money(f.low, f.currency)} to {money(f.high, f.currency)} · {money(f.actualToDate, f.currency)} so far · {f.method === "weekday" ? "day-of-week adjusted" : "flat daily level"}, {f.historyDays} days of history
      </span>
      <details>
        <summary className="muted">How this is calculated</summary>
        <p className="muted">{f.basis}</p>
      </details>
    </div>
  );
}

/** One saved report: live result, forecast (when enabled) and note markers. */
export function ReportResult({ id, demo, compact, reloadKey = 0 }: { id: string; demo?: boolean; compact?: boolean; reloadKey?: number }) {
  // Keyed by URL so toggling demo data or reloading never shows a stale result or error (v only busts the key).
  const { data: d, error: err } = useKeyedFetch<RunResponse>(`/api/reports/${id}?run=1${demo ? "&demo=1" : ""}${reloadKey ? `&v=${reloadKey}` : ""}`);
  if (err) return <div className="notice error" role="alert">{err}</div>;
  if (!d) return <p className="muted small">Loading…</p>;
  const r = d.result;
  const fc = d.forecast?.available ? d.forecast.daily : undefined;
  return (
    <div>
      {r.source === "fixture" && <div className="demo-banner">Demo data.</div>}
      <p className="small muted">
        {RANGE_LABEL(d.report.range)} ({r.query.start} to {r.query.end}) · total {money(r.total, r.currency)}
      </p>
      {d.forecast && <ForecastSummary f={d.forecast} />}
      {d.report.chart === "stacked" && (r.rows.length > 0 || fc?.length) && <StackedChart r={r} label={d.report.name} forecast={fc} annotations={d.annotations} />}
      {!compact && (
        <table className="data-table">
          <thead><tr><th scope="col">Group</th><th scope="col" className="num">Cost</th></tr></thead>
          <tbody>{r.groups.map((g) => <tr key={g.group}><td className="mono">{g.group}</td><td className="num">{money(g.total, r.currency)}</td></tr>)}</tbody>
        </table>
      )}
    </div>
  );
}

/** Dated notes on a report: list, add and delete (editors). */
function ReportNotes({ reportId, editable, onChange }: { reportId: string; editable: boolean; onChange: () => void }) {
  const [notes, setNotes] = useState<ReportAnnotation[]>([]);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = async () => setNotes((await api<{ annotations: ReportAnnotation[] }>(`/api/reports/${reportId}/annotations`)).annotations);
  useLoadEffect(() => load().catch((e: Error) => setMsg({ ok: false, text: e.message })), [reportId]);
  const add = async () => {
    setMsg(null);
    try {
      await api(`/api/reports/${reportId}/annotations`, { method: "POST", body: { date, text } });
      setText("");
      await load();
      onChange();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const remove = async (a: ReportAnnotation) => {
    if (!window.confirm(`Delete the note for ${a.date}?`)) return;
    try {
      await api(`/api/reports/${reportId}/annotations/${a.id}`, { method: "DELETE" });
      await load();
      onChange();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <section className="panel" aria-label="Notes">
      <h2 className="panel-title">Notes</h2>
      <p className="small muted">Dated notes (a migration, a launch, a price change) shown as markers on the chart and included in scheduled sends when they fall inside the report&apos;s range.</p>
      {msg && <div className={msg.ok ? "notice" : "notice error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
      {notes.length ? (
        <table className="data-table">
          <thead><tr><th scope="col">Date</th><th scope="col">Note</th><th scope="col">By</th>{editable && <th scope="col"><span className="sr-only">Actions</span></th>}</tr></thead>
          <tbody>
            {notes.map((a) => (
              <tr key={a.id}>
                <td className="mono">{a.date}</td>
                <td>{a.text}</td>
                <td className="small muted">{a.createdBy}</td>
                {editable && <td><button type="button" className="button small" onClick={() => void remove(a)} aria-label={`Delete note for ${a.date}`}>Delete</button></td>}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="small muted">No notes yet.</p>
      )}
      {editable && (
        <div className="cost-controls">
          <label className="field"><span className="field-label">Date</span><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
          <label className="field"><span className="field-label">Note (max 280)</span><input value={text} maxLength={280} onChange={(e) => setText(e.target.value)} placeholder="Moved batch jobs to Graviton" /></label>
          <div className="wizard-row"><button type="button" className="button primary" disabled={!text.trim() || !date} onClick={() => void add()}>Add note</button></div>
        </div>
      )}
    </section>
  );
}

export function ReportsView() {
  const id = useSearchParams().get("id");
  const router = useRouter();
  const [reports, setReports] = useState<SavedReport[]>([]);
  const [channels, setChannels] = useState<{ id: string; name: string; kind: string }[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [demo, setDemo] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [folderFilter, setFolderFilter] = useState<string | null>(null);
  const role = useRole();
  // Unsaved folder / forecast edits for the open report; otherwise its saved values.
  const [settingsEdit, setSettingsEdit] = useState<{ id: string | undefined; folder: string; forecast: boolean } | null>(null);
  // Unsaved schedule edits for the open report; otherwise its saved schedule.
  const [schedEdit, setSchedEdit] = useState<{ id: string | undefined; s: ReportSchedule | null } | null>(null);
  const load = async () => {
    const [r, c] = await Promise.all([api<{ reports: SavedReport[] }>("/api/reports"), fetchRole().then((role) => (role === "admin" || role === "editor" ? api<{ channels: { id: string; name: string; kind: string }[] }>("/api/notifications/channels") : { channels: [] })).catch(() => ({ channels: [] }))]);
    setReports(r.reports);
    setChannels(c.channels);
  };
  useLoadEffect(() => load().catch((e: Error) => setMsg({ ok: false, text: e.message })), []);
  const rep = reports.find((r) => r.id === id);
  const sched = schedEdit && schedEdit.id === rep?.id ? schedEdit.s : rep?.schedule ?? null;
  const setSched = (s: ReportSchedule | null) => setSchedEdit({ id: rep?.id, s });
  const settings = settingsEdit && settingsEdit.id === rep?.id ? settingsEdit : { id: rep?.id, folder: rep?.folder ?? "", forecast: Boolean(rep?.forecast) };
  const folders = [...new Set(reports.map((r) => r.folder).filter((f): f is string => Boolean(f)))].sort();

  /** PUT the open report with every saved field, overriding `patch`. */
  const putReport = async (patch: Partial<Pick<SavedReport, "folder" | "forecast" | "schedule">>, okText: string) => {
    if (!rep) return;
    setMsg(null);
    try {
      const body = { name: rep.name, description: rep.description, params: rep.params, filter: rep.filter, range: rep.range, chart: rep.chart, folder: rep.folder, forecast: Boolean(rep.forecast), schedule: rep.schedule, ...patch };
      await api(`/api/reports/${rep.id}`, { method: "PUT", body });
      await load();
      setReloadKey((k) => k + 1);
      setMsg({ ok: true, text: okText });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const saveSchedule = (schedule: ReportSchedule | null) => putReport({ schedule: schedule ?? undefined }, schedule ? "Schedule saved. Reports go out with the daily digest run." : "Schedule removed.");
  const saveSettings = () => putReport({ folder: settings.folder, forecast: settings.forecast }, "Report settings saved.");
  const shown = folderFilter === null ? reports : reports.filter((r) => (r.folder ?? "") === folderFilter);
  const sendNow = async () => {
    if (!rep || !window.confirm(`Send "${rep.name}" to its channels now?`)) return;
    try {
      const s = await api<{ sent: number; failed: number; rateLimited: number }>(`/api/reports/${rep.id}/send`, { method: "POST" });
      setMsg({ ok: !s.failed, text: `Sent ${s.sent}, failed ${s.failed}, rate-limited ${s.rateLimited}.` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const remove = async () => {
    if (!rep || !window.confirm(`Delete "${rep.name}"? It is also removed from dashboards.`)) return;
    await api(`/api/reports/${rep.id}`, { method: "DELETE" }).catch((e: Error) => setMsg({ ok: false, text: e.message }));
    router.push("/aws/reports");
    await load().catch(() => undefined);
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>{rep ? rep.name : "Saved reports"}</h1>
        <p className="muted">{rep ? rep.description ?? RANGE_LABEL(rep.range) : "Cost explorer views you saved. Open one, schedule it to email or Slack via your notification channels, or add it to a dashboard."}</p>
      </header>
      {msg && <div className={msg.ok ? "notice" : "notice error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
      {!id && (
        <section className="panel">
          {folders.length > 0 && (
            <label className="field">
              <span className="field-label">Folder</span>
              <select value={folderFilter ?? "*"} onChange={(e) => setFolderFilter(e.target.value === "*" ? null : e.target.value)}>
                <option value="*">All folders</option>
                {folders.map((f) => <option key={f} value={f}>{f}</option>)}
                <option value="">No folder</option>
              </select>
            </label>
          )}
          {shown.length ? (
            groupByFolder(shown).map(([folder, list]) => (
              <div key={folder || "-"} className="report-folder">
                {folders.length > 0 && <h2 className="panel-title">{folder || "No folder"} <span className="muted small">({list.length})</span></h2>}
                <table className="data-table">
                  <thead><tr><th scope="col">Report</th><th scope="col">Range</th><th scope="col">Schedule</th><th scope="col">Forecast</th><th scope="col">Owner</th></tr></thead>
                  <tbody>
                    {list.map((r) => (
                      <tr key={r.id}>
                        <td><a href={`/aws/reports?id=${r.id}`}>{r.name}</a></td>
                        <td>{RANGE_LABEL(r.range)}</td>
                        <td>{r.schedule ? (r.schedule.frequency === "weekly" ? `Weekly, ${WEEKDAYS[(r.schedule.weekday ?? 1) - 1]}` : `Monthly, day ${r.schedule.dayOfMonth}`) : "—"}</td>
                        <td>{r.forecast ? "Month end" : "—"}</td>
                        <td className="small muted">{r.createdBy}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))
          ) : reports.length ? (
            <p className="muted small">No reports in this folder.</p>
          ) : (
            <p className="muted small">No reports yet. In the <a href="/aws/costs">cost explorer</a>, choose a view and click &quot;Save as report&quot;.</p>
          )}
        </section>
      )}
      {id && !rep && reports.length > 0 && <div className="notice error">Report not found.</div>}
      {rep && (
        <>
          <section className="panel">
            <div className="wizard-row">
              <a className="button" href={`/aws/costs?${rep.params}${rep.filter ? `&filter=${encodeURIComponent(rep.filter)}` : ""}`}>Open in cost explorer</a>
              <a className="button" href={`/api/reports/${rep.id}/pdf${demo ? "?demo=1" : ""}`} download>Download PDF</a>
              <label className="small"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> Demo data</label>
              <button type="button" className="button danger" onClick={() => void remove()}>Delete</button>
            </div>
            {reportFilterText(rep) && (
              <p className="small muted">
                Filter: <code>{reportFilterText(rep)}</code>
              </p>
            )}
            <ReportResult id={rep.id} demo={demo} reloadKey={reloadKey} />
          </section>
          {canEdit(role) && (
            <section className="panel" aria-label="Report settings">
              <h2 className="panel-title">Folder and forecast</h2>
              <div className="cost-controls">
                <label className="field">
                  <span className="field-label">Folder (use / for sub-folders)</span>
                  <input list="report-folders" value={settings.folder} maxLength={80} onChange={(e) => setSettingsEdit({ ...settings, folder: e.target.value })} placeholder="Finance/Monthly close" />
                  <datalist id="report-folders">{folders.map((f) => <option key={f} value={f} />)}</datalist>
                </label>
                <label className="small">
                  <input type="checkbox" checked={settings.forecast} disabled={rep.range.kind === "last-month"} onChange={(e) => setSettingsEdit({ ...settings, forecast: e.target.checked })} /> Show a month-end forecast
                  {rep.range.kind === "last-month" && <span className="muted"> (needs a range that includes today)</span>}
                </label>
              </div>
              <div className="wizard-row"><button type="button" className="button primary" onClick={() => void saveSettings()}>Save</button></div>
            </section>
          )}
          <ReportNotes reportId={rep.id} editable={canEdit(role)} onChange={() => setReloadKey((k) => k + 1)} />
          <section className="panel" aria-label="Schedule">
            <h2 className="panel-title">Schedule</h2>
            {!channels.length && <p className="small muted">No enabled notification channels. An admin can add email, Slack, Teams or webhook channels in Admin → Notifications.</p>}
            <label className="small">
              <input type="checkbox" checked={Boolean(sched)} onChange={(e) => setSched(e.target.checked ? { frequency: "weekly", weekday: 1, channelIds: [] } : null)} /> Send on a schedule
            </label>
            {sched && (
              <div className="cost-controls">
                <label className="field">
                  <span className="field-label">Frequency</span>
                  <select value={sched.frequency} onChange={(e) => setSched(e.target.value === "weekly" ? { frequency: "weekly", weekday: 1, channelIds: sched.channelIds } : { frequency: "monthly", dayOfMonth: 1, channelIds: sched.channelIds })}>
                    <option value="weekly">Weekly</option><option value="monthly">Monthly</option>
                  </select>
                </label>
                {sched.frequency === "weekly" ? (
                  <label className="field">
                    <span className="field-label">Day</span>
                    <select value={sched.weekday} onChange={(e) => setSched({ ...sched, weekday: Number(e.target.value) })}>
                      {WEEKDAYS.map((w, i) => <option key={w} value={i + 1}>{w}</option>)}
                    </select>
                  </label>
                ) : (
                  <label className="field"><span className="field-label">Day of month (1-28)</span><input type="number" min={1} max={28} value={sched.dayOfMonth} onChange={(e) => setSched({ ...sched, dayOfMonth: Number(e.target.value) })} /></label>
                )}
                <fieldset className="field">
                  <legend className="field-label">Channels</legend>
                  {channels.map((c) => (
                    <label key={c.id} className="small">
                      <input type="checkbox" checked={sched.channelIds.includes(c.id)} onChange={(e) => setSched({ ...sched, channelIds: e.target.checked ? [...sched.channelIds, c.id] : sched.channelIds.filter((x) => x !== c.id) })} /> {c.name} ({c.kind})
                    </label>
                  ))}
                </fieldset>
              </div>
            )}
            <div className="wizard-row">
              <button type="button" className="button primary" onClick={() => void saveSchedule(sched)}>Save schedule</button>
              {rep.schedule && <button type="button" className="button" onClick={() => void sendNow()}>Send now</button>}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
