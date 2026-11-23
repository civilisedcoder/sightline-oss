"use client";

import { useState } from "react";
import { api } from "./api";
import { useLoadEffect } from "@/app/_components/product/hooks";

interface Key {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdBy: string;
  createdAt: string;
  expiresAt?: string;
  lastUsedAt?: string;
  revokedAt?: string;
  active: boolean;
}

const day = (s?: string) => (s ? new Date(s).toLocaleDateString() : "—");

export function ApiKeysAdmin() {
  const [keys, setKeys] = useState<Key[] | null>(null);
  const [scopes, setScopes] = useState<string[]>([]);
  const [f, setF] = useState({ name: "", scopes: [] as string[], expiresInDays: "90" });
  const [created, setCreated] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = async () => {
    const d = await api<{ keys: Key[]; scopes: string[] }>("/api/admin/api-keys");
    setKeys(d.keys);
    setScopes(d.scopes);
  };
  useLoadEffect(() => load().catch((e: Error) => setMsg({ ok: false, text: e.message })), []);
  const create = async () => {
    setMsg(null);
    setCreated(null);
    try {
      const d = await api<{ key: string }>("/api/admin/api-keys", { method: "POST", body: { name: f.name, scopes: f.scopes, expiresInDays: f.expiresInDays ? Number(f.expiresInDays) : undefined } });
      setCreated(d.key);
      setF({ name: "", scopes: [], expiresInDays: "90" });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const revoke = async (k: Key) => {
    if (!window.confirm(`Revoke "${k.name}"? Anything using it stops working at once.`)) return;
    try {
      await api(`/api/admin/api-keys/${k.id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  if (!keys) return msg ? <div className="notice error">{msg.text}</div> : <div className="empty-state">Loading…</div>;
  return (
    <div className="admin-grid">
      <section className="panel">
        <h2 className="panel-title">New API key</h2>
        <p className="muted small">
          Keys are scoped. Read scopes cover scans, opportunities, IaC, reports, budgets, dashboards, notifications, custom providers, unit metrics and LLM usage (de-duplicated, with reconciliation); write scopes can create, update or delete saved reports, virtual tags, budgets, dashboards, notification channels and rules, custom providers (including FOCUS CSV cost imports) and unit metrics (including their daily values). Never AWS, Send now or test sends, share-link management or PDF; channel secrets are write-only. Use them with the REST API at <code>/api/v1/…</code> or the MCP server at <code>/api/mcp</code>, as <code>Authorization: Bearer slk_…</code>. Only a hash is stored; the key is shown once.
        </p>
        <div className="form-grid">
          <label className="field">
            <span className="field-label">Name</span>
            <input value={f.name} maxLength={60} placeholder="e.g. Finance dashboard" onChange={(e) => setF({ ...f, name: e.target.value })} />
          </label>
          <fieldset className="field">
            <legend className="field-label">Scopes</legend>
            {scopes.map((s) => (
              <label className="small" key={s}>
                <input type="checkbox" checked={f.scopes.includes(s)} onChange={(e) => setF({ ...f, scopes: e.target.checked ? [...f.scopes, s] : f.scopes.filter((x) => x !== s) })} /> {s}
              </label>
            ))}
          </fieldset>
          <label className="field">
            <span className="field-label">Expires after (days, blank = never)</span>
            <input value={f.expiresInDays} inputMode="numeric" onChange={(e) => setF({ ...f, expiresInDays: e.target.value.replace(/\D/g, "") })} />
          </label>
        </div>
        <button className="button primary" disabled={!f.name.trim() || !f.scopes.length} onClick={() => void create()}>
          Create key
        </button>
        {created && (
          <div className="notice success" role="status">
            Copy this key now; it won&apos;t be shown again: <code style={{ userSelect: "all", wordBreak: "break-all" }}>{created}</code>
          </div>
        )}
        {msg && <div className={msg.ok ? "notice success" : "notice error"}>{msg.text}</div>}
      </section>
      <section className="panel">
        <h2 className="panel-title">Keys</h2>
        {keys.length === 0 ? (
          <div className="empty-state">No keys yet.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Key</th>
                <th>Scopes</th>
                <th>Created</th>
                <th>Expires</th>
                <th>Last used</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id}>
                  <td>{k.name}</td>
                  <td>
                    <code>{k.prefix}…</code>
                  </td>
                  <td className="small">{k.scopes.join(", ")}</td>
                  <td className="small">
                    {day(k.createdAt)} by {k.createdBy}
                  </td>
                  <td className="small">{day(k.expiresAt)}</td>
                  <td className="small">{day(k.lastUsedAt)}</td>
                  <td>{k.active ? <button className="button" onClick={() => void revoke(k)}>Revoke</button> : <span className="muted small">{k.revokedAt ? "revoked" : "expired"}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
