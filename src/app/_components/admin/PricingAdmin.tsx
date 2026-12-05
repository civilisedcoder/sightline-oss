"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";

interface SourceRecord {
  id: string;
  region?: string;
  status: string;
  sourceVersion?: string;
  publishedAt?: string;
  fetchedAt: string;
  bytes?: number;
  durationMs?: number;
  skus: number;
  error?: string;
}
interface Run {
  id: string;
  startedAt: string;
  finishedAt: string;
  trigger: string;
  actor?: string;
  status: string;
  activated?: string;
  bytes: number;
  skus: number;
  changes?: { changed: number; added: number; sample: { key: string; from?: number; to: number }[] };
  rejected?: { source: string; reasons: string[] }[];
  error?: string;
  sources?: SourceRecord[];
}
interface View {
  stamp: { version: string; source: "synced" | "bundled"; asOf: string };
  running: boolean;
  config: { mode: string; schedule: string | null; nextAt: string | null; due: boolean; dueReason: string; regions: string[]; bedrockRegions: string[]; awsBaseUrl: string; feedUrl: string | null; guards: { maxChangedPct: number; changeThresholdPct: number; maxMissingPct: number }; warnings: string[] };
  bundled: { version: string; asOf: string; skus: number };
  active: null | { version: string; createdAt: string; restoredAt: string | null; skus: number; sources: SourceRecord[]; feed: null | { version: string; issuedAt: string; keyId: string; tables: string[] } };
  versions: { version: string; createdAt: string; skus: number; active: boolean }[];
  runs: Run[];
}

const utc = (s?: string | null) => (s ? s.replace("T", " ").slice(0, 16) + " UTC" : "–");
const mb = (b?: number) => (b ? `${(b / 1048576).toFixed(1)} MB` : "–");
const STATUS_CLASS: Record<string, string> = { ok: "status-ok", unchanged: "status-ok", partial: "status-warn", rejected: "status-warn", locked: "status-warn", error: "status-over", failed: "status-over" };

export function PricingAdmin() {
  const [v, setV] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<View>("/api/admin/pricing").then(setV, (e: Error) => setError(e.message)), []);
  useEffect(() => {
    load();
  }, [load]);
  // Poll while a sync runs.
  useEffect(() => {
    if (!v?.running) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [v?.running, load]);

  const syncNow = async () => {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await api("/api/admin/pricing/sync", { method: "POST" });
      setMsg("Sync started. AWS offer files are streamed and filtered; unchanged offers are skipped. This usually takes under a minute.");
      setTimeout(load, 1500);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const restore = async (version: string | null) => {
    if (!confirm(version ? `Use price version ${version}?` : "Go back to the prices bundled with this build?")) return;
    setError(null);
    try {
      setV(await api<View>("/api/admin/pricing/restore", { method: "POST", body: { version } }));
      setMsg(version ? `Now using ${version}.` : "Now using the bundled prices.");
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const last = v?.runs[0];
  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Price data</h2>
          <button type="button" className="button primary" onClick={syncNow} disabled={busy || !v || v.running || v.config.mode === "off"}>
            {v?.running ? "Syncing…" : "Sync now"}
          </button>
        </div>
        <p className="muted small">
          Savings and cost estimates use AWS list prices. Sightline refreshes them from the public AWS Price List (no AWS credentials, no cost) and LLM API prices from a signed Sightline feed, on a schedule, without waiting for a new release. Each sync is checked before it is used: a source with too many large changes or missing prices is rejected and its last good prices kept. See <Link href="/docs/pricing-data">Pricing data</Link> in the docs.
        </p>
        {error && <div className="notice error">{error}</div>}
        {msg && <div className="notice">{msg}</div>}
        {v && (
          <>
            {v.config.warnings.map((w) => (
              <div key={w} className="notice">
                {w}
              </div>
            ))}
            <div className="stats">
              <div className="stat">
                <div className="stat-label">Prices in use</div>
                <div className="stat-value small mono">{v.stamp.version}</div>
                <div className="muted small">{v.stamp.source === "synced" ? `AWS Price List as of ${v.stamp.asOf}` : `Bundled with this build (${v.stamp.asOf})`}</div>
              </div>
              <div className="stat">
                <div className="stat-label">Last sync</div>
                <div className="stat-value small">{last ? <span className={`badge ${STATUS_CLASS[last.status] ?? ""}`}>{last.status}</span> : "Never"}</div>
                <div className="muted small">{last ? `${utc(last.finishedAt)} · ${last.trigger}` : "–"}</div>
              </div>
              <div className="stat">
                <div className="stat-label">Schedule</div>
                <div className="stat-value small">{v.config.mode === "on" ? v.config.schedule : v.config.mode === "off" ? "Off" : "External cron"}</div>
                <div className="muted small">{v.config.mode === "on" ? `Next: ${v.config.due ? "due now" : utc(v.config.nextAt)}` : v.config.mode === "off" ? "SIGHTLINE_PRICING_SYNC=off" : "POST /api/cron/run?job=pricing"}</div>
              </div>
              <div className="stat">
                <div className="stat-label">Prices</div>
                <div className="stat-value">{(v.active?.skus ?? v.bundled.skus).toLocaleString()}</div>
                <div className="muted small">bundled: {v.bundled.skus.toLocaleString()}</div>
              </div>
            </div>
            <p className="muted small">
              Regions: <span className="mono">{v.config.regions.join(", ")}</span> · Bedrock: <span className="mono">{v.config.bedrockRegions.join(", ")}</span> · Source: <span className="mono">{v.config.awsBaseUrl}</span>
              {v.config.feedUrl ? (
                <>
                  {" "}
                  · Feed: <span className="mono">{v.config.feedUrl}</span>
                </>
              ) : (
                " · LLM price feed: off"
              )}{" "}
              · Guards: reject when over {v.config.guards.maxChangedPct}% of prices move more than {v.config.guards.changeThresholdPct}%, or over {v.config.guards.maxMissingPct}% are missing.
            </p>
          </>
        )}
      </section>

      {v?.active && (
        <section className="panel">
          <h2 className="panel-title">Sources in the active version</h2>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Source</th>
                <th scope="col">Region</th>
                <th scope="col">Status</th>
                <th scope="col">AWS version</th>
                <th scope="col">Fetched</th>
                <th scope="col">Size</th>
                <th scope="col">Prices</th>
              </tr>
            </thead>
            <tbody>
              {v.active.sources.map((s) => (
                <tr key={`${s.id}:${s.region ?? ""}`}>
                  <td className="mono small">{s.id}</td>
                  <td className="mono small">{s.region ?? "–"}</td>
                  <td>
                    <span className={`badge ${STATUS_CLASS[s.status] ?? ""}`}>{s.status}</span>
                    {s.error && <div className="muted small">{s.error}</div>}
                  </td>
                  <td className="mono small">{s.sourceVersion ?? "–"}</td>
                  <td className="mono small">{utc(s.fetchedAt)}</td>
                  <td className="small">{mb(s.bytes)}</td>
                  <td className="small">{s.skus}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {v.active.feed && (
            <p className="muted small">
              LLM price feed {v.active.feed.version}, issued {utc(v.active.feed.issuedAt)}, signed by key <span className="mono">{v.active.feed.keyId}</span> ({v.active.feed.tables.join(", ")}).
            </p>
          )}
        </section>
      )}

      {v && (
        <section className="panel">
          <h2 className="panel-title">Versions and rollback</h2>
          <p className="muted small">The last three synced versions are kept. Rolling back takes effect at once; the next scheduled sync moves forward again.</p>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Version</th>
                <th scope="col">Created</th>
                <th scope="col">Prices</th>
                <th scope="col">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {v.versions.map((b) => (
                <tr key={b.version}>
                  <td className="mono small">{b.version}</td>
                  <td className="mono small">{utc(b.createdAt)}</td>
                  <td className="small">{b.skus}</td>
                  <td>
                    {b.active ? (
                      <span className="badge ok">In use</span>
                    ) : (
                      <button type="button" className="button" onClick={() => restore(b.version)}>
                        Use this version
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              <tr>
                <td className="mono small">{v.bundled.version}</td>
                <td className="small">Bundled with this build</td>
                <td className="small">{v.bundled.skus}</td>
                <td>
                  {v.stamp.source === "bundled" ? (
                    <span className="badge ok">In use</span>
                  ) : (
                    <button type="button" className="button" onClick={() => restore(null)}>
                      Use bundled prices
                    </button>
                  )}
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      )}

      {v && v.runs.length > 0 && (
        <section className="panel">
          <h2 className="panel-title">Recent syncs</h2>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Started</th>
                <th scope="col">Trigger</th>
                <th scope="col">Result</th>
                <th scope="col">Downloaded</th>
                <th scope="col">Changes</th>
              </tr>
            </thead>
            <tbody>
              {v.runs.map((r) => (
                <tr key={r.id}>
                  <td className="mono small">{utc(r.startedAt)}</td>
                  <td className="small">
                    {r.trigger}
                    {r.actor ? ` (${r.actor})` : ""}
                  </td>
                  <td className="small">
                    <span className={`badge ${STATUS_CLASS[r.status] ?? ""}`}>{r.status}</span>
                    {r.activated && <div className="mono muted small">→ {r.activated}</div>}
                    {r.rejected && r.rejected.length > 0 && <div className="muted small">Rejected: {r.rejected.map((x) => `${x.source}: ${x.reasons.join(", ")}`).join("; ")}</div>}
                    {r.error && <div className="muted small">{r.error}</div>}
                  </td>
                  <td className="small">{mb(r.bytes)}</td>
                  <td className="small">
                    {r.changes ? `${r.changes.changed} changed, ${r.changes.added} added` : "–"}
                    {r.changes?.sample.slice(0, 3).map((c) => (
                      <div key={c.key} className="mono muted small">
                        {c.key}: {c.from ?? "new"} → {c.to}
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
