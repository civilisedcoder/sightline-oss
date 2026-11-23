"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/app/_components/admin/api";
import { EeSlot } from "@/app/_components/plugins/EeSlot";
import { money } from "@/app/_components/product/format";
import type { CustomProvider, ImportRecord } from "@/lib/custom-providers/store";
import type { ParsedImport } from "@/lib/custom-providers/focus";

const VENDORS: Record<string, string> = { datadog: "Datadog", snowflake: "Snowflake", "mongodb-atlas": "MongoDB Atlas", databricks: "Databricks", confluent: "Confluent Cloud", "redis-cloud": "Redis Cloud", newrelic: "New Relic" };
const vendorOf = (kind?: string) => VENDORS[kind ?? ""] ?? "Datadog";

type Preview = Omit<ParsedImport, "lines">;
type Msg = { ok: boolean; text: string; errors?: string[] } | null;

function useProviders() {
  const [providers, setProviders] = useState<CustomProvider[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    api<{ providers: CustomProvider[] }>("/api/custom-providers").then(
      (r) => setProviders(r.providers),
      (e: Error) => setError(e.message)
    );
  }, []);
  useEffect(reload, [reload]);
  return { providers, error, reload };
}

/** Upload with a dry run first; any 422 carries line-numbered errors. */
async function upload(id: string, file: File, opts: { dryRun: boolean; spread: boolean }) {
  const qs = new URLSearchParams({ ...(opts.dryRun ? { dryRun: "1" } : {}), ...(opts.spread ? {} : { spread: "0" }) });
  const res = await fetch(`/api/custom-providers/${id}/imports?${qs}`, { method: "POST", headers: { "Content-Type": "text/csv" }, body: await file.text(), cache: "no-store" });
  const j = (await res.json().catch(() => ({}))) as { error?: string; errors?: string[]; preview?: Preview; changes?: ImportRecord["changes"]; import?: ImportRecord };
  if (!res.ok) throw Object.assign(new Error(j.error ?? `Upload failed (${res.status})`), { errors: j.errors });
  return j;
}

const monthsOf = (p: CustomProvider) => Object.entries(p.months).sort((a, b) => b[0].localeCompare(a[0]));

function ProviderCard({ p, onChanged }: { p: CustomProvider; onChanged: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [spread, setSpread] = useState(true);
  const [preview, setPreview] = useState<{ preview: Preview; changes: ImportRecord["changes"] } | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<ImportRecord[]>([]);
  const loadHistory = useCallback(() => {
    api<{ imports: ImportRecord[] }>(`/api/custom-providers/${p.id}/imports`).then((r) => setHistory(r.imports), () => setHistory([]));
  }, [p.id]);
  useEffect(loadHistory, [loadHistory]);

  const check = async () => {
    if (!file) return;
    setBusy(true);
    setMsg(null);
    setPreview(null);
    try {
      const r = await upload(p.id, file, { dryRun: true, spread });
      setPreview({ preview: r.preview!, changes: r.changes ?? [] });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message, errors: (e as { errors?: string[] }).errors });
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await upload(p.id, file, { dryRun: false, spread });
      setMsg({ ok: true, text: r.import?.outcome === "unchanged" ? "This exact file is already imported for these months; nothing changed." : `Imported ${r.import?.rows.toLocaleString("en-GB")} rows into ${r.import?.months.join(", ")}.` });
      setPreview(null);
      setFile(null);
      loadHistory();
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message, errors: (e as { errors?: string[] }).errors });
    } finally {
      setBusy(false);
    }
  };
  const total = Object.values(p.months).reduce((s, m) => s + m.billed, 0);

  return (
    <section className="panel" data-testid={`provider-${p.id}`}>
      <h2 className="panel-title">
        {p.name} <span className="badge">{p.currency}</span>
      </h2>
      {p.description && <p className="muted small">{p.description}</p>}
      <p className="small">
        {Object.keys(p.months).length ? (
          <>
            <strong>{money(total, p.currency)}</strong> billed across {Object.keys(p.months).length} month(s).{" "}
            <Link href={`/aws/costs?groupBy=service&filter.provider=${encodeURIComponent(p.name)}`}>Open in cost explorer</Link>
          </>
        ) : (
          p.connector ? "No data yet. Run a sync below." : "No data yet. Upload a FOCUS CSV below."
        )}
      </p>
      {monthsOf(p).length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col">Billed</th>
              <th scope="col">Effective</th>
              <th scope="col">Lines</th>
              <th scope="col">Imported</th>
            </tr>
          </thead>
          <tbody>
            {monthsOf(p).map(([m, s]) => (
              <tr key={m}>
                <td className="mono">{m}</td>
                <td>{money(s.billed, p.currency)}</td>
                <td>{money(s.effective, p.currency)}</td>
                <td>{s.lines.toLocaleString("en-GB")}</td>
                <td className="small">{s.importedAt.slice(0, 16).replace("T", " ")} UTC</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {p.connector ? (
        <EeSlot name="SaasConnectorNote" props={{ p, onChanged }} />
      ) : (
      <form
        className="cost-controls"
        onSubmit={(e) => {
          e.preventDefault();
          void check();
        }}
      >
        <label className="field">
          <span className="field-label">FOCUS CSV</span>
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setPreview(null);
              setMsg(null);
            }}
          />
        </label>
        <label className="small">
          <input type="checkbox" checked={spread} onChange={(e) => setSpread(e.target.checked)} /> Spread multi-day charges evenly over their charge period
        </label>
        <button type="submit" className="button" disabled={!file || busy}>
          {busy && !preview ? "Checking…" : "Check file"}
        </button>
      </form>
      )}
      {msg && (
        <div className={msg.ok ? "notice" : "notice error"} role={msg.ok ? "status" : "alert"}>
          {msg.text}
          {msg.errors && msg.errors.length > 1 && (
            <ul className="small">
              {msg.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {preview && (
        <div className="panel" data-testid="import-preview">
          <h3>Preview: nothing is stored until you confirm</h3>
          <p className="small">
            {preview.preview.rows.toLocaleString("en-GB")} rows · {money(preview.preview.billed, p.currency)} billed · {money(preview.preview.effective, p.currency)} effective
            {preview.preview.spreadRows ? ` · ${preview.preview.spreadRows} multi-day row(s) spread` : ""}
          </p>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Month</th>
                <th scope="col">Currently stored</th>
                <th scope="col">After import</th>
              </tr>
            </thead>
            <tbody>
              {preview.changes.map((c) => (
                <tr key={c.month}>
                  <td className="mono">{c.month}</td>
                  <td>{c.before ? money(c.before, p.currency) : "—"}</td>
                  <td>{money(c.after, p.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">
            Columns used: {Object.values(preview.preview.columns).join(", ")}
            {preview.preview.ignoredColumns.length ? ` · ignored: ${preview.preview.ignoredColumns.join(", ")}` : ""}
          </p>
          {preview.preview.warnings.map((w) => (
            <div key={w} className="notice warn" role="note">
              {w}
            </div>
          ))}
          <button type="button" className="button primary" onClick={() => void confirm()} disabled={busy}>
            {busy ? "Importing…" : `Import and replace ${preview.changes.length} month(s)`}
          </button>
        </div>
      )}
      {history.length > 0 && (
        <details>
          <summary className="small">Import history ({history.length})</summary>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">When (UTC)</th>
                <th scope="col">By</th>
                <th scope="col">Months</th>
                <th scope="col">Rows</th>
                <th scope="col">Billed</th>
                <th scope="col">Outcome</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td className="small">{h.at.slice(0, 16).replace("T", " ")}</td>
                  <td className="small">{h.by}</td>
                  <td className="mono small">{h.months.join(", ")}</td>
                  <td>{h.rows.toLocaleString("en-GB")}</td>
                  <td>{money(h.billed, p.currency)}</td>
                  <td>{h.outcome}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}

/** A connector-managed provider: where its data comes from, last sync, and Sync now. */
export function CustomProvidersView() {
  const { providers, error, reload } = useProviders();
  return (
    <div className="page">
      <header className="page-head">
        <h1>Custom providers</h1>
        <p className="muted">
          Connect Datadog, Snowflake, MongoDB Atlas, Databricks, Confluent Cloud, Redis Cloud or New Relic natively (in Settings) or import any other SaaS or third-party bill as a FOCUS 1.x CSV. Imported costs appear next to AWS in the <Link href="/aws/costs?groupBy=provider">cost explorer</Link> (group or filter by Provider), saved reports, dashboards, budgets, virtual tags, showback and unit costs. Each upload replaces the months it contains, so re-importing never double-counts.
        </p>
      </header>
      {error && <div className="notice error" role="alert">{error}</div>}
      {providers && !providers.length && (
        <div className="empty-state">
          No custom providers yet. <Link href="/custom/settings">Add one in Settings</Link>, then upload its CSV here. See the <Link href="/custom/setup">CSV format</Link>.
        </div>
      )}
      {providers?.map((p) => <ProviderCard key={p.id} p={p} onChanged={reload} />)}
    </div>
  );
}

/** Create, rename and delete providers; clear a month. */
export function CustomProvidersSettingsView() {
  const { providers, reload } = useProviders();
  const [f, setF] = useState({ name: "", currency: "USD", description: "" });
  const [msg, setMsg] = useState<Msg>(null);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: ok });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  };
  return (
    <div className="page">
      <header className="page-head">
        <h1>Custom providers settings</h1>
        <p className="muted">A provider is one bill (for example Datadog, Snowflake, MongoDB Atlas, Databricks, Confluent Cloud, Redis Cloud or New Relic) in one currency. Sightline does not convert currencies: rows in a different currency from your AWS bill are left out of combined views, with a warning. Editors and admins can change these.</p>
      </header>
      {msg && <div className={msg.ok ? "notice" : "notice error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">Provider</th>
            <th scope="col">Currency</th>
            <th scope="col">Months stored</th>
            <th scope="col" />
          </tr>
        </thead>
        <tbody>
          {(providers ?? []).map((p) => (
            <tr key={p.id}>
              <td>{p.name}</td>
              <td>{p.currency}</td>
              <td className="mono small">
                {monthsOf(p).map(([m]) => (
                  <span key={m}>
                    {m}{" "}
                    <button
                      type="button"
                      className="link-button small"
                      aria-label={`Clear ${m} for ${p.name}`}
                      onClick={() => window.confirm(`Delete ${p.name}'s imported data for ${m}?`) && void run(() => api(`/api/custom-providers/${p.id}/imports?month=${m}`, { method: "DELETE" }), `Cleared ${m}.`)}
                    >
                      clear
                    </button>{" "}
                  </span>
                ))}
              </td>
              <td>
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    const name = window.prompt("New name", p.name);
                    if (name && name !== p.name) void run(() => api(`/api/custom-providers/${p.id}`, { method: "PUT", body: { name } }), "Renamed.");
                  }}
                >
                  Rename
                </button>{" "}
                {p.connector ? (
                  <span className="muted small">Synced by its {vendorOf(p.connector.kind)} connection (delete the connection below)</span>
                ) : (
                  <button type="button" className="button" onClick={() => window.confirm(`Delete ${p.name} and all of its imported cost data?`) && void run(() => api(`/api/custom-providers/${p.id}`, { method: "DELETE" }), "Provider deleted.")}>
                    Delete
                  </button>
                )}
              </td>
            </tr>
          ))}
          {providers && !providers.length && (
            <tr>
              <td colSpan={4} className="muted">No providers yet.</td>
            </tr>
          )}
        </tbody>
      </table>
      <EeSlot name="SaasConnectionsAdmin" props={{ onChanged: reload }} />
      <form
        className="panel form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => api("/api/custom-providers", { method: "POST", body: f }), `Added ${f.name}. Upload its CSV on the Providers page.`).then(() => setF({ name: "", currency: f.currency, description: "" }));
        }}
      >
        <h2>Add a provider</h2>
        <label className="field">
          <span className="field-label">Name (shown as the Provider)</span>
          <input value={f.name} placeholder="Datadog" maxLength={40} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </label>
        <label className="field">
          <span className="field-label">Billing currency (ISO 4217)</span>
          <input value={f.currency} maxLength={3} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} />
        </label>
        <label className="field">
          <span className="field-label">Description (optional)</span>
          <input value={f.description} maxLength={300} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </label>
        <button type="submit" className="button primary">
          Add provider
        </button>
      </form>
    </div>
  );
}

const SAMPLE = `ChargePeriodStart,ChargePeriodEnd,BilledCost,EffectiveCost,BillingCurrency,ServiceName,SubAccountId,RegionId,SkuId,ResourceId,Tags
2026-10-01T00:00:00Z,2026-10-02T00:00:00Z,41.20,38.90,USD,Infrastructure Monitoring,org-main,us1,infra-hosts,,"{""team"":""platform""}"
2026-10-01T00:00:00Z,2026-10-02T00:00:00Z,12.75,12.75,USD,Log Management,org-main,us1,logs-ingested-gb,,"{""team"":""payments"",""env"":""prod""}"
2026-10-01T00:00:00Z,2026-11-01T00:00:00Z,310.00,310.00,USD,APM,org-main,us1,apm-hosts,,"{""team"":""payments""}"
`;

const COLUMNS: [string, string, string][] = [
  ["ChargePeriodStart", "Required", "ISO 8601 date or UTC date-time (2026-10-01 or 2026-10-01T00:00:00Z). Other formats such as 01/10/2026 are rejected, not guessed."],
  ["ChargePeriodEnd", "Optional", "Exclusive end. Charges longer than a day (a monthly subscription line) are spread evenly over the days, with the rounding remainder on the last day so the row still sums exactly. Untick “spread” to book them on the start day."],
  ["BilledCost", "Required", "Plain number, negative for credits (no currency symbols or thousands separators). Used for unblended and net unblended."],
  ["EffectiveCost", "Optional", "Used for amortized and net amortized; BilledCost when absent."],
  ["BillingCurrency", "Optional", "Must equal the provider's currency."],
  ["ServiceName", "Optional", "Becomes Service (the provider name when empty)."],
  ["SubAccountId / BillingAccountId", "Optional", "Becomes Account."],
  ["RegionId / RegionName", "Optional", "Becomes Region."],
  ["SkuId / ChargeDescription", "Optional", "Becomes Usage type."],
  ["ResourceId", "Optional", "Becomes Resource ID."],
  ["Tags", "Optional", 'JSON object, e.g. {"team":"payments"}. Usable by tag filters, virtual tags and showback.'],
];

/** Column reference and a sample file. */
export function CustomProvidersSetupView() {
  return (
    <div className="page">
      <header className="page-head">
        <h1>Custom providers: CSV format</h1>
        <p className="muted">
          Sightline reads FinOps <a href="https://focus.finops.org" target="_blank" rel="noreferrer">FOCUS</a> 1.x column names, so a FOCUS export from a vendor (or a reshaped invoice export) uploads as-is. Short aliases are also accepted for hand-made files: date, cost, currency, service, account, region, usage_type, resource_id, tags. Other columns are ignored. Limits: 10 MB and 200,000 rows per upload; 50,000 distinct day/service/account/region/SKU/resource/tag lines per month.
        </p>
      </header>
      <ol className="panel">
        <li>
          Add the provider in <Link href="/custom/settings">Settings</Link> with its billing currency.
        </li>
        <li>
          Upload the CSV on <Link href="/custom">Providers &amp; imports</Link>. Sightline checks every row first and shows the per-month totals before anything is stored; a file with any error stores nothing and lists the problem lines.
        </li>
        <li>Re-upload whole months whenever the vendor finalises the bill: each upload replaces the months it contains and leaves other months untouched. Uploading the identical file again changes nothing.</li>
      </ol>
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">Column</th>
            <th scope="col" />
            <th scope="col">How Sightline uses it</th>
          </tr>
        </thead>
        <tbody>
          {COLUMNS.map(([c, req, how]) => (
            <tr key={c}>
              <td className="mono">{c}</td>
              <td className="small">{req}</td>
              <td className="small">{how}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <section className="panel">
        <h2 className="panel-title">Sample</h2>
        <pre className="mono small">{SAMPLE}</pre>
        <a className="button" href={`data:text/csv;charset=utf-8,${encodeURIComponent(SAMPLE)}`} download="sightline-focus-sample.csv">
          Download sample CSV
        </a>
      </section>
    </div>
  );
}
