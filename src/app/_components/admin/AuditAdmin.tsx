"use client";

import { useCallback, useState } from "react";
import { api } from "./api";
import { useLoadEffect } from "@/app/_components/product/hooks";

interface Entry {
  id: string;
  at: string;
  action: string;
  actor: { sub: string; email?: string; role?: string; via?: string };
  target?: string;
  outcome: string;
  details?: Record<string, unknown>;
  ip?: string;
}

const FILTERS = [
  ["", "All"],
  ["auth.", "Logins"],
  ["config.", "Config changes"],
  ["api.change", "API changes"],
  ["cron.", "Scheduler"],
  ["notify.", "Notifications"],
  ["jira.", "Jira"],
] as const;

/** Read-only view of the append-only audit log (hash-chained). */
export function AuditAdmin() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [chainOk, setChainOk] = useState<boolean | null>(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(true);
  const load = useCallback(
    async (before?: string) => {
      try {
        const q = new URLSearchParams({ limit: "100" });
        if (filter) q.set("action", filter);
        if (before) q.set("before", before);
        const r = await api<{ entries: Entry[]; chain: { ok: boolean } }>(`/api/admin/audit?${q}`);
        setEntries((prev) => (before ? [...prev, ...r.entries] : r.entries));
        setChainOk(r.chain.ok);
        setMore(r.entries.length === 100);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [filter]
  );
  useLoadEffect(() => load(), [load]);
  return (
    <section className="panel">
      <h2 className="panel-title">Audit log</h2>
      <p className="muted small">
        Append-only: entries can&apos;t be edited or deleted from Sightline (Postgres rejects UPDATE/DELETE; the file store only appends), and each entry carries the hash of the previous one.{" "}
        {chainOk === false ? <strong className="notice-inline">Hash chain check failed on this page: the log may have been altered.</strong> : chainOk ? "Hash chain verified for this page." : ""}
      </p>
      <label className="field">
        <span className="field-label">Show</span>
        <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          {FILTERS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
      {error && <div className="notice error">{error}</div>}
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">When (UTC)</th>
            <th scope="col">Who</th>
            <th scope="col">Action</th>
            <th scope="col">Target</th>
            <th scope="col">Outcome</th>
            <th scope="col">Details</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.id}>
              <td className="mono small">{e.at.replace("T", " ").slice(0, 19)}</td>
              <td className="small">
                {e.actor.email ?? e.actor.sub}
                <div className="muted">
                  {e.actor.role ?? ""} {e.actor.via ? `· ${e.actor.via}` : ""} {e.ip ? `· ${e.ip}` : ""}
                </div>
              </td>
              <td className="mono small">{e.action}</td>
              <td className="small">{e.target}</td>
              <td className="small">{e.outcome}</td>
              <td className="mono small">{e.details ? Object.entries(e.details).map(([k, v]) => `${k}=${String(v)}`).join(" ") : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {more && entries.length > 0 && (
        <button type="button" className="button small" onClick={() => void load(entries[entries.length - 1]!.id)}>
          Older
        </button>
      )}
    </section>
  );
}
