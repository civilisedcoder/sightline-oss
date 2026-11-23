"use client";

import { useState } from "react";
import { BILLED_DIRECTIONS, DIRECTION_LABEL, type CostBucket, type FlowDirection, type NetworkFlowConfig, type NetworkFlowReport } from "@/lib/network-flow/types";
import { money } from "./format";
import { useJson } from "./useJson";
import { useLoadEffect } from "./hooks";

const SOURCE_LABEL: Record<NetworkFlowReport["source"], string> = { athena: "Flow logs via Athena", "logs-insights": "Flow logs via CloudWatch Logs Insights", s3: "Flow logs read from S3", fixture: "Demo flow logs" };
const BILL_LABEL: Record<NetworkFlowReport["billSource"], string> = { cur: "CUR 2.0 (Athena)", "cost-explorer": "Cost Explorer", fixture: "Demo bill" };
const gb = (v: number | undefined) => (v === undefined ? "—" : v >= 100 ? `${v.toLocaleString("en-GB", { maximumFractionDigits: 0 })} GB` : `${v.toFixed(2)} GB`);
const pct = (n: number) => `${Math.round(n * 100)}%`;

type FormFields = { source: NetworkFlowConfig["source"]; region: string; database: string; table: string; workgroup: string; partition: string; logGroups: string; bucket: string; prefix: string; hive: boolean };
const EMPTY: FormFields = { source: "athena", region: "eu-west-2", database: "", table: "", workgroup: "sightline-cur", partition: "none", logGroups: "", bucket: "", prefix: "", hive: false };

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json" } });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

function FlowSourceCard({ onSaved }: { onSaved: () => void }) {
  const [f, setF] = useState<FormFields>(EMPTY);
  const [saved, setSaved] = useState<NetworkFlowConfig | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    const s = await json<{ state: { networkFlow?: NetworkFlowConfig } }>("/api/setup/aws");
    setSaved(s.state.networkFlow);
    const c = s.state.networkFlow;
    if (c) setF({ ...EMPTY, ...c, logGroups: c.source === "logs-insights" ? c.logGroups.join(", ") : "", hive: c.source === "s3" ? c.hive : false } as FormFields);
  };
  useLoadEffect(() => load().catch((e: Error) => setError(e.message)), []);
  const save = async (body: unknown) => {
    setBusy(true);
    setError(null);
    try {
      await json("/api/setup/aws", { method: "PUT", body: JSON.stringify({ networkFlow: body }) });
      await load();
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const input = (k: keyof FormFields, label: string, placeholder = "") => (
    <label className="field">
      <span className="field-label">{label}</span>
      <input className="mono" value={String(f[k])} placeholder={placeholder} spellCheck={false} autoComplete="off" onChange={(e) => setF({ ...f, [k]: e.target.value })} />
    </label>
  );
  return (
    <section className="panel" aria-labelledby="flow-source-title">
      <h2 className="panel-title" id="flow-source-title">
        VPC Flow Logs source <span className="muted small">(read-only, admin)</span>
      </h2>
      <p className="small muted">
        Sightline reads flow logs you already deliver. Athena scales to any volume; Logs Insights suits CloudWatch Logs delivery; the S3 source reads the .log.gz objects directly and is for small accounts. Deploy{" "}
        <span className="mono">deploy/in-account/network-flow</span> to grant the extra read-only permissions. See the Network flow cost guide.
      </p>
      <div className="wizard-grid">
        <label className="field">
          <span className="field-label">Source</span>
          <select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value as FormFields["source"] })}>
            <option value="athena">Athena table</option>
            <option value="logs-insights">CloudWatch Logs Insights</option>
            <option value="s3">S3 bucket (direct)</option>
          </select>
        </label>
        {input("region", "Region")}
        {f.source === "athena" && (
          <>
            {input("database", "Glue database")}
            {input("table", "Glue table", "vpc_flow_logs")}
            {input("workgroup", "Athena workgroup")}
            <label className="field">
              <span className="field-label">Partitions</span>
              <select value={f.partition} onChange={(e) => setF({ ...f, partition: e.target.value })}>
                <option value="none">None (filter on start only)</option>
                <option value="dt-dash">dt = YYYY-MM-DD</option>
                <option value="dt-slash">dt = YYYY/MM/DD</option>
                <option value="day-slash">day = YYYY/MM/DD (projection)</option>
                <option value="ymd">year / month / day (Hive)</option>
              </select>
            </label>
          </>
        )}
        {f.source === "logs-insights" && input("logGroups", "Log groups (comma separated)", "/vpc/flow-logs")}
        {f.source === "s3" && (
          <>
            {input("bucket", "Bucket")}
            {input("prefix", "Prefix before AWSLogs/")}
            <label className="small">
              <input type="checkbox" checked={f.hive} onChange={(e) => setF({ ...f, hive: e.target.checked })} /> Hive-compatible prefixes
            </label>
          </>
        )}
      </div>
      <div className="wizard-row">
        <button type="button" className="button primary" disabled={busy} onClick={() => void save({ ...f, logGroups: f.logGroups })}>
          {busy ? "Saving…" : "Save source"}
        </button>
        {saved && (
          <button type="button" className="link-button small" disabled={busy} onClick={() => void save(null)}>
            Disconnect
          </button>
        )}
      </div>
      {error && (
        <p className="small field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function BucketTable({ title, rows, currency, caption }: { title: string; rows: CostBucket[]; currency: string; caption?: string }) {
  if (!rows.length) return null;
  return (
    <section className="panel">
      <h2 className="panel-title">{title}</h2>
      {caption && <p className="muted small">{caption}</p>}
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Region</th>
            {BILLED_DIRECTIONS.map((d) => (
              <th key={d} scope="col" className="num">
                {DIRECTION_LABEL[d]}
              </th>
            ))}
            <th scope="col" className="num">
              Total
            </th>
            <th scope="col" className="num">
              Traffic
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 25).map((b) => (
            <tr key={`${b.region}|${b.key}`}>
              <td className="mono small">{b.label}</td>
              <td className="small">{b.region}</td>
              {BILLED_DIRECTIONS.map((d) => (
                <td key={d} className="num">
                  {b.cost[d] ? money(b.cost[d], currency) : "—"}
                </td>
              ))}
              <td className="num">
                <strong>{money(b.totalCost, currency)}</strong>
              </td>
              <td className="num small">{gb(b.totalGb)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Data-transfer spend attributed from VPC Flow Logs, per direction, resource and VPC. */
export function NetworkFlowView() {
  const [days, setDays] = useState(14);
  const [demo, setDemo] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const { data, error, loading, reload } = useJson<NetworkFlowReport>(`/api/aws/network-flow?days=${days}${demo ? "&demo=1" : ""}${refresh ? `&refresh=1&r=${refresh}` : ""}`);
  const notConfigured = Boolean(error && /Connect a VPC Flow Logs source/.test(error));
  const cur = data?.currency ?? "GBP";
  const saving = data?.opportunities.reduce((s, o) => s + o.economics.estimatedMonthlySaving, 0) ?? 0;
  const coverage = data && data.totals.billedCost > 0 ? data.totals.attributedCost / data.totals.billedCost : 0;
  return (
    <div className="page">
      <header className="page-head">
        <h1>Network flow cost</h1>
        <p className="muted">
          Data-transfer charges from your bill, attributed to VPCs, subnets, network interfaces and resources using the VPC Flow Logs you already collect. Inter-AZ, NAT gateway, internet and cross-Region traffic, priced at your own billed rates. Read-only.
        </p>
      </header>
      <div className="panel cost-controls" aria-label="Network flow options">
        <label className="field">
          <span className="field-label">Window</span>
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[7, 14, 30].map((d) => (
              <option key={d} value={d}>
                Last {d} days
              </option>
            ))}
          </select>
        </label>
        <label className="small">
          <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> Demo data
        </label>
        {!demo && data && (
          <button type="button" className="button" onClick={() => setRefresh(Date.now())} disabled={loading}>
            Re-query
          </button>
        )}
      </div>
      {error && !notConfigured && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {(notConfigured || (data && data.source !== "fixture")) && !demo && <FlowSourceCard onSaved={() => void reload()} />}
      {notConfigured && !demo && <p className="muted small">Not configured yet. Tick Demo data to see a sample network.</p>}
      {loading && !data && <div className="empty-state">Querying flow logs and the bill…</div>}
      {data && (
        <>
          {data.source === "fixture" && <div className="demo-banner">Demo network and bill, not your account.</div>}
          {data.warnings.map((w) => (
            <div key={w} className="notice warn" role="note">
              {w}
            </div>
          ))}
          <section className="stats" aria-label="Network cost summary">
            <div className="stat">
              <div className="stat-label">Billed data transfer (VPC traffic)</div>
              <div className="stat-value">{money(data.totals.billedCost, cur)}</div>
              <div className="muted small">
                {data.window.start} to {data.window.end} (exclusive), {BILL_LABEL[data.billSource]}
              </div>
            </div>
            <div className="stat">
              <div className="stat-label">Attributed from flow logs</div>
              <div className="stat-value">{money(data.totals.attributedCost, cur)}</div>
              <div className="muted small">{pct(coverage)} of billed, {SOURCE_LABEL[data.source]}</div>
            </div>
            <div className="stat">
              <div className="stat-label">Unattributed</div>
              <div className="stat-value">{money(data.totals.unattributedCost, cur)}</div>
              <div className="muted small">VPCs without flow logs, deleted interfaces, row caps</div>
            </div>
            <div className="stat">
              <div className="stat-label">Potential saving / month</div>
              <div className="stat-value">{money(saving, cur)}</div>
              <div className="muted small">{data.opportunities.length} opportunit{data.opportunities.length === 1 ? "y" : "ies"}</div>
            </div>
          </section>
          <section className="panel">
            <h2 className="panel-title">By direction</h2>
            <p className="muted small">Each Region and direction reconciles to the bill: observed traffic is priced at the billed rate and never exceeds the billed amount.</p>
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Direction</th>
                  <th scope="col">Region</th>
                  <th scope="col" className="num">Billed</th>
                  <th scope="col" className="num">Billed volume</th>
                  <th scope="col" className="num">Seen in flow logs</th>
                  <th scope="col" className="num">Rate / GB</th>
                  <th scope="col" className="num">Attributed</th>
                  <th scope="col" className="num">Unattributed</th>
                </tr>
              </thead>
              <tbody>
                {data.directions.map((d) => (
                  <tr key={`${d.region}|${d.direction}`}>
                    <td>{DIRECTION_LABEL[d.direction]}</td>
                    <td className="small">{d.region}</td>
                    <td className="num">{money(d.billedCost, cur)}</td>
                    <td className="num small">{gb(d.billedGb)}</td>
                    <td className="num small">
                      {gb(d.observedGb)}
                      {d.scaled && <span className="muted"> (scaled)</span>}
                    </td>
                    <td className="num small">{d.ratePerGb === undefined ? "—" : money(d.ratePerGb, cur, 4)}</td>
                    <td className="num">{money(d.attributedCost, cur)}</td>
                    <td className="num">{money(d.unattributedCost, cur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section className="panel">
            <h2 className="panel-title">Opportunities ({data.opportunities.length})</h2>
            {!data.opportunities.length ? (
              <p className="muted small">No network change clears the saving thresholds in this window.</p>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Recommendation</th>
                    <th scope="col" className="num">Saving / month</th>
                    <th scope="col">Confidence</th>
                    <th scope="col">Risk</th>
                    <th scope="col">Effort</th>
                  </tr>
                </thead>
                <tbody>
                  {data.opportunities.map((o) => (
                    <tr key={o.id}>
                      <td>
                        <strong>{o.recommendation.summary}</strong>
                        <div className="small">{typeof o.evidence[0] === "string" ? o.evidence[0] : o.evidence[0]?.summary}</div>
                        <div className="muted small">{o.economics.basis}</div>
                        <div className="muted small">{o.recommendation.reasoning}</div>
                        {o.recommendation.implementation && <div className="mono small">{o.recommendation.implementation}</div>}
                      </td>
                      <td className="num">{money(o.economics.estimatedMonthlySaving, o.economics.currency)}</td>
                      <td className="small">{pct(o.analysis.confidence)}</td>
                      <td className="small">{o.analysis.risk}</td>
                      <td className="small">{o.analysis.effort}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section className="panel">
            <h2 className="panel-title">Top talkers</h2>
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">From</th>
                  <th scope="col">To</th>
                  <th scope="col">Direction</th>
                  <th scope="col" className="num">Traffic</th>
                  <th scope="col" className="num">Cost</th>
                </tr>
              </thead>
              <tbody>
                {data.topTalkers.map((t) => (
                  <tr key={`${t.region}|${t.from}|${t.to}|${t.direction}`}>
                    <td className="mono small">{t.fromLabel}</td>
                    <td className="mono small">{t.toLabel}</td>
                    <td className="small">{DIRECTION_LABEL[t.direction as FlowDirection]}</td>
                    <td className="num small">{gb(t.gb)}</td>
                    <td className="num">{money(t.cost, cur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <BucketTable title="By resource" rows={data.byResource} currency={cur} />
          <BucketTable title="By VPC" rows={data.byVpc} currency={cur} />
          <BucketTable title="By subnet" rows={data.bySubnet} currency={cur} />
          <BucketTable title="By network interface" rows={data.byEni} currency={cur} />
          <section className="panel">
            <h2 className="panel-title">Flow log coverage</h2>
            <ul className="small">
              {data.coverage.map((c) => (
                <li key={`${c.region}|${c.vpcId}`}>
                  <span className="mono">{c.vpcId}</span> ({c.region}): {c.hasFlowLog ? "flow log active" : c.detail}
                </li>
              ))}
            </ul>
            <p className="muted small">
              {data.flow.rows.toLocaleString("en-GB")} aggregated flow rows; fields: {data.flow.fields.join(", ") || "—"}. {data.flow.skippedNatRows} NAT gateway rows skipped (counted on source interfaces). {data.flow.unknownInterfaces} rows from interfaces Sightline can&apos;t see.
            </p>
          </section>
          {data.billOutsideVpc.length > 0 && (
            <section className="panel">
              <h2 className="panel-title">Network charges flow logs can&apos;t see</h2>
              <p className="muted small">
                S3, CloudFront and other service transfer ({money(data.totals.outsideVpcCost, cur)}) and endpoint / Transit Gateway processing ({money(data.totals.otherNetworkCost, cur)}). Shown for completeness, not attributed.
              </p>
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Service</th>
                    <th scope="col">Usage type</th>
                    <th scope="col" className="num">Volume</th>
                    <th scope="col" className="num">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {data.billOutsideVpc.map((l) => (
                    <tr key={`${l.service}|${l.usageType}|${l.region}`}>
                      <td className="small">{l.service}</td>
                      <td className="mono small">{l.usageType}</td>
                      <td className="num small">{gb(l.usageGb)}</td>
                      <td className="num">{money(l.cost, cur)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}
    </div>
  );
}
