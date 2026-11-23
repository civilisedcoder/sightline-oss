"use client";

import { useState } from "react";
import { api } from "@/app/_components/admin/api";
import { useLoadEffect } from "@/app/_components/product/hooks";
import type { ShareView } from "@/lib/exports/shares";

/**
 * Admin-only: publish the dashboard as a read-only snapshot link for people
 * without a Sightline login. The URL is shown once; Sightline keeps only a hash.
 */
export function SharePanel({ dashboardId }: { dashboardId: string }) {
  const [shares, setShares] = useState<ShareView[]>([]);
  const [days, setDays] = useState(30);
  const [notes, setNotes] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const base = `/api/dashboards/${dashboardId}/shares`;
  const load = async () => setShares((await api<{ shares: ShareView[] }>(base)).shares);
  useLoadEffect(() => load().catch((e: Error) => setMsg({ ok: false, text: e.message })), [dashboardId]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  const create = () =>
    run(async () => {
      const r = await api<{ url: string }>(base, { method: "POST", body: { expiresInDays: days, includeNotes: notes } });
      setUrl(r.url);
    });

  return (
    <section className="panel" aria-label="Share links">
      <h2 className="panel-title">Share outside Sightline</h2>
      <p className="small muted">
        Anyone with the link can view a frozen snapshot of this dashboard (figures as of when the link was made or last refreshed) and download it as a PDF, without signing in. Links expire, can be revoked at any time, and never run cost queries.
      </p>
      {msg && <div className={msg.ok ? "notice" : "notice error"} role="alert">{msg.text}</div>}
      <div className="wizard-row">
        <label className="small">
          Expires after{" "}
          <input type="number" min={1} max={90} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Expiry in days" style={{ width: "4.5rem" }} /> days
        </label>
        <label className="small"><input type="checkbox" checked={notes} onChange={(e) => setNotes(e.target.checked)} /> Include report notes</label>
        <button type="button" className="button primary" disabled={busy} onClick={() => void create()}>Create share link</button>
      </div>
      {url && (
        <div className="notice" role="status">
          Copy this link now; it is not shown again.{" "}
          <input readOnly value={url} aria-label="Share link" onFocus={(e) => e.currentTarget.select()} style={{ width: "100%" }} />
          <button type="button" className="link-button small" onClick={() => void navigator.clipboard?.writeText(url).then(() => setMsg({ ok: true, text: "Copied." }))}>Copy</button>
        </div>
      )}
      {shares.length > 0 && (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr><th>Status</th><th>Created</th><th>Snapshot</th><th>Expires</th><th>Notes</th><th /></tr>
            </thead>
            <tbody>
              {shares.map((s) => (
                <tr key={s.id}>
                  <td>{s.status}{s.demo ? " (demo data)" : ""}</td>
                  <td className="small">{s.createdAt.slice(0, 16).replace("T", " ")} UTC by {s.createdBy}</td>
                  <td className="small">{s.refreshedAt.slice(0, 16).replace("T", " ")} UTC</td>
                  <td className="small">{s.expiresAt.slice(0, 10)}</td>
                  <td className="small">{s.includeNotes ? "Included" : "Hidden"}</td>
                  <td>
                    {s.status === "active" && (
                      <>
                        <button type="button" className="link-button small" disabled={busy} onClick={() => void run(async () => { await api(`${base}/${s.id}`, { method: "PUT" }); setMsg({ ok: true, text: "Snapshot refreshed; the link now shows current figures." }); })}>Refresh</button>{" "}
                        <button type="button" className="link-button small" disabled={busy} onClick={() => { if (window.confirm("Revoke this link? Anyone using it loses access immediately.")) void run(async () => { await api(`${base}/${s.id}`, { method: "DELETE" }); }); }}>Revoke</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
