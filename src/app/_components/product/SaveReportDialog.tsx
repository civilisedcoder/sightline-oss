"use client";

import { useState } from "react";
import { api } from "@/app/_components/admin/api";

/** Save the current cost explorer view as a report (range is relative unless fixed). */
export function SaveReportDialog({ params, onClose }: { params: string; onClose: () => void }) {
  const [name, setName] = useState("");
  const [range, setRange] = useState<"last-days" | "month-to-date" | "last-month">("last-days");
  const [days, setDays] = useState(30);
  const [folder, setFolder] = useState("");
  const [forecast, setForecast] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; id?: string } | null>(null);
  const save = async () => {
    setMsg(null);
    try {
      const r = await api<{ report: { id: string } }>("/api/reports", { method: "POST", body: { name, params, range: range === "last-days" ? { kind: range, days } : { kind: range }, folder, forecast: forecast && range !== "last-month" } });
      setMsg({ ok: true, text: "Saved.", id: r.report.id });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <section className="panel" role="dialog" aria-label="Save as report">
      <h2 className="panel-title">Save as report</h2>
      <div className="cost-controls">
        <label className="field">
          <span className="field-label">Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="EC2 by team, amortized" />
        </label>
        <label className="field">
          <span className="field-label">Date range</span>
          <select value={range} onChange={(e) => setRange(e.target.value as typeof range)}>
            <option value="last-days">Last N days</option>
            <option value="month-to-date">Month to date</option>
            <option value="last-month">Last month</option>
          </select>
        </label>
        {range === "last-days" && (
          <label className="field">
            <span className="field-label">Days</span>
            <input type="number" min={1} max={400} value={days} onChange={(e) => setDays(Number(e.target.value))} />
          </label>
        )}
        <label className="field">
          <span className="field-label">Folder (optional)</span>
          <input value={folder} maxLength={80} onChange={(e) => setFolder(e.target.value)} placeholder="Finance/Monthly close" />
        </label>
        <label className="small">
          <input type="checkbox" checked={forecast && range !== "last-month"} disabled={range === "last-month"} onChange={(e) => setForecast(e.target.checked)} /> Month-end forecast
        </label>
      </div>
      <div className="wizard-row">
        <button type="button" className="button primary" disabled={!name.trim()} onClick={() => void save()}>
          Save
        </button>
        <button type="button" className="button" onClick={onClose}>
          Close
        </button>
        {msg && (
          <span role="status" className={msg.ok ? "small" : "small error"}>
            {msg.text} {msg.id && <a href={`/aws/reports?id=${msg.id}`}>Open report</a>}
          </span>
        )}
      </div>
    </section>
  );
}
