"use client";

import { useEffect, useState } from "react";
import { api } from "./api";

interface Status {
  cronConfigured: boolean;
  status: Record<string, { at: string; ok: boolean; summary: unknown }>;
}

export function ScheduleAdmin() {
  const [s, setS] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Status>("/api/admin/schedule").then(setS, (e: Error) => setError(e.message));
  }, []);
  return (
    <section className="panel">
      <h2 className="panel-title">Scheduled scans and alerts</h2>
      <p className="muted small">
        Jobs: <code>scan</code> (AWS scan), <code>alerts</code> (anomalies, budgets and new high-value opportunities → routing rules), <code>digest</code> (weekly digest on its configured day), <code>pricing</code> (refresh AWS and LLM list prices; see <a href="/admin/pricing">Pricing data</a>), <code>updates</code> (check for a newer release) and <code>all</code> (scan, alerts, digest, IaC). They run when <code>POST /api/cron/run?job=…</code> receives a token signed with <code>SIGHTLINE_CRON_SECRET</code>: from the in-account EventBridge Scheduler stack (<code>deploy/in-account/scheduler</code>) or your own cron with <code>node scripts/cron-token.mjs</code>.
      </p>
      {error && <div className="notice error">{error}</div>}
      {s && (
        <>
          <p className="small">{s.cronConfigured ? "SIGHTLINE_CRON_SECRET is set: the cron endpoint is active." : "SIGHTLINE_CRON_SECRET is not set (32+ characters): the cron endpoint refuses all calls."}</p>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Job</th>
                <th scope="col">Last run (UTC)</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {Object.keys(s.status).length === 0 && (
                <tr>
                  <td colSpan={3} className="muted small">
                    No scheduled runs yet.
                  </td>
                </tr>
              )}
              {Object.entries(s.status).map(([job, r]) => (
                <tr key={job}>
                  <td className="mono">{job}</td>
                  <td className="mono small">{r.at.replace("T", " ").slice(0, 19)}</td>
                  <td className="small">
                    {r.ok ? "OK" : "Errors"} <span className="mono muted">{JSON.stringify(r.summary).slice(0, 300)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
