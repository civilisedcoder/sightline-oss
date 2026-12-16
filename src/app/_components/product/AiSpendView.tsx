"use client";

import { useMemo, useState, type ReactNode } from "react";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import type { AiSpendForecast, AiSpendResult } from "@/lib/ai-spend/types";
import type { ScenarioResult } from "@/lib/ai-spend/scenarios";
import { BEDROCK_PRICES, cheaperSameFamily } from "@/lib/ai-spend/pricing";
import { Bars } from "./Bars";
import { OpportunityDrawer } from "./OpportunityDrawer";
import { OpportunityList } from "./OpportunityList";
import { money, pct } from "./format";

export type AiSpendData = Omit<AiSpendResult, "records"> & { recordCount?: number };
export type ScenarioBodyInput = Record<string, unknown>;
export type ScenarioRunner = (body: ScenarioBodyInput) => Promise<{ scenario?: ScenarioResult; forecast?: AiSpendForecast | null }>;

/** "invocation:team" → "team (request metadata)"; tag dimensions unchanged. */
export function dimensionLabel(dim: string): string {
  if (dim === "invocation:iam-principal") return "IAM principal (invocation logs)";
  if (dim.startsWith("invocation:")) return `${dim.slice("invocation:".length)} (request metadata)`;
  return dim;
}

function tokens(n: number): string {
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n));
}

/** Daily billed spend (solid) + projection (dashed). Pure SVG. */
function TrendChart({ daily, forecast, currency }: { daily: { date: string; value: number }[]; forecast?: AiSpendForecast | null; currency: string }) {
  const proj = (forecast?.points ?? []).slice(0, 30);
  const all = [...daily, ...proj];
  if (all.length < 2) return <p className="muted small">Not enough daily data for a trend yet.</p>;
  const W = 640;
  const H = 160;
  const max = Math.max(...all.map((p) => p.value), 1);
  const x = (i: number) => (i / (all.length - 1)) * (W - 8) + 4;
  const y = (v: number) => H - 6 - (v / max) * (H - 18);
  const line = (pts: { value: number }[], offset: number) => pts.map((p, i) => `${i === 0 ? "M" : "L"}${x(i + offset).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  return (
    <figure className="trend">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Daily AI spend, peak ${money(max, currency)} per day, with a 30-day projection`}>
        <path d={line(daily, 0)} className="trend-actual" />
        {proj.length > 0 && <path d={line([daily[daily.length - 1], ...proj], daily.length - 1)} className="trend-projection" />}
      </svg>
      <figcaption className="muted small">
        Solid: billed daily spend (Cost Explorer). Dashed: projection. Peak {money(max, currency)}/day.
      </figcaption>
    </figure>
  );
}

export function AiSpendView({
  ai,
  explainFor,
  runScenario,
  sample = false,
}: {
  ai: AiSpendData;
  explainFor?: (o: CostOpportunity) => ReactNode;
  runScenario: ScenarioRunner;
  sample?: boolean;
}) {
  const s = ai.summary;
  const c = s.currency;
  const [open, setOpen] = useState<CostOpportunity | null>(null);
  const [forecast, setForecast] = useState<AiSpendForecast | null | undefined>(s.forecast);
  const [growth, setGrowth] = useState(0);
  const firstAttr = s.byAttribution[0];
  const saving = ai.opportunities.reduce((t, o) => t + o.economics.estimatedMonthlySaving, 0);

  return (
    <div className="dashboard ai-spend">
      {sample && (
        <div className="demo-banner" role="note">
          <strong>Sample AI spend.</strong> Fictional Bedrock usage generated from fixtures. Prices are AWS public list prices.
        </div>
      )}
      <div className="stats">
        <div className="stat stat-hero">
          <div className="stat-label">AI spend, last {s.window.days} days</div>
          <div className="stat-value">{money(s.total, c)}</div>
          <div className="muted small">{money(s.monthlyRunRate, c)} / month run rate · billed</div>
        </div>
        <div className="stat">
          <div className="stat-label">Potential saving / month</div>
          <div className="stat-value saving">{money(saving, c)}</div>
          <div className="muted small">{money(saving * 12, c)} a year · {ai.opportunities.length} opportunit{ai.opportunities.length === 1 ? "y" : "ies"}</div>
        </div>
        <div className="stat">
          <div className="stat-label">Projected next 30 days</div>
          <div className="stat-value">{money(forecast?.next30Days, c)}</div>
          <div className="muted small">projection · linear trend</div>
        </div>
        <div className="stat">
          <div className="stat-label">Unattributed</div>
          <div className="stat-value">{firstAttr ? pct(firstAttr.unattributedShare) : "—"}</div>
          <div className="muted small">{firstAttr ? `of spend has no "${dimensionLabel(firstAttr.dimension)}" value` : "set SIGHTLINE_AI_ATTRIBUTION_TAGS"}</div>
        </div>
      </div>

      <section className="panel" aria-labelledby="ai-models">
        <h2 className="panel-title" id="ai-models">By model</h2>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Model</th>
                <th scope="col" className="num">Billed</th>
                <th scope="col" className="num">List-price estimate</th>
                <th scope="col" className="num">Input tokens</th>
                <th scope="col" className="num">Output tokens</th>
                <th scope="col" className="num">Invocations</th>
              </tr>
            </thead>
            <tbody>
              {s.byModel.map((b) => (
                <tr key={b.key}>
                  <th scope="row">{b.label}</th>
                  <td className="num">{money(b.billedCost, c)}</td>
                  <td className="num">{b.estimatedCost !== undefined ? money(b.estimatedCost, "USD") : <span className="muted">no verified price</span>}</td>
                  <td className="num">{tokens(b.inputTokens)}</td>
                  <td className="num">{tokens(b.outputTokens)}</td>
                  <td className="num">{tokens(b.invocations)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">
          Billed {money(s.reconciliation.billed, c)} vs list-price estimate {money(s.reconciliation.estimated, "USD")} — gap{" "}
          {money(s.reconciliation.gap, c)} ({s.reconciliation.gapPercent}%). {s.reconciliation.note}
        </p>
      </section>

      <details className="panel disclosure">
      <summary>Spend breakdowns by owner, region and account</summary>
      <div className="grid-2">
        {s.byAttribution.length === 0 ? (
          <section className="panel">
            <h2 className="panel-title">By owner</h2>
            <p className="muted small">
              No attribution tags configured. Set <code>SIGHTLINE_AI_ATTRIBUTION_TAGS=app,team,customer</code> and activate them as cost
              allocation tags; all spend is shown as unattributed until then.
            </p>
          </section>
        ) : (
          s.byAttribution.map((a) => (
            <Bars
              key={a.dimension}
              title={`By ${dimensionLabel(a.dimension)} · ${pct(a.unattributedShare)} unattributed`}
              currency={c}
              rows={a.buckets.map((b) => ({ label: b.label, sublabel: pct(b.share), total: b.billedCost }))}
            />
          ))
        )}
        <Bars title="By region" currency={c} rows={s.byRegion.filter((b) => b.billedCost > 0).map((b) => ({ label: b.label, total: b.billedCost }))} />
        {s.byAccount.length > 1 && (
          <Bars title="By account" currency={c} rows={s.byAccount.map((b) => ({ label: b.label, total: b.billedCost }))} />
        )}
      </div>

      {ai.invocationLogs && <InvocationLogsPanel logs={ai.invocationLogs} currency={c} />}
      </details>

      <section className="panel" aria-labelledby="ai-trend">
        <div className="panel-head">
          <h2 className="panel-title" id="ai-trend">Trend and projection</h2>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              void runScenario({ kind: "forecast", monthlyGrowthRate: growth / 100 }).then((r) => setForecast(r.forecast ?? null));
            }}
          >
            <label className="small">
              Extra growth / month (%){" "}
              <input type="number" min={-90} max={500} step={1} value={growth} onChange={(e) => setGrowth(Number(e.target.value))} />
            </label>
            <button type="submit" className="button small">Project</button>
          </form>
        </div>
        <TrendChart daily={s.daily} forecast={forecast} currency={c} />
        {forecast && (
          <p className="muted small">
            {forecast.note} Next 30 days {money(forecast.next30Days, c)} · next 90 days {money(forecast.next90Days, c)} · annualised{" "}
            {money(forecast.annualised, c)}.
          </p>
        )}
      </section>

      <ScenarioBuilder ai={ai} runScenario={runScenario} />

      <section className="panel" aria-labelledby="ai-opps">
        <h2 className="panel-title" id="ai-opps">AI spend opportunities</h2>
        <OpportunityList items={ai.opportunities} onOpen={setOpen} />
      </section>

      <p className="muted small">
        Price table {ai.priceTable.version} · {ai.priceTable.models} models · AWS public list prices (USD) from{" "}
        <a href={ai.priceTable.source} rel="noreferrer" target="_blank">{ai.priceTable.source}</a>. Models without a verified price get no estimate.
      </p>
      <OpportunityDrawer opportunity={open} onClose={() => setOpen(null)} explain={open && explainFor ? explainFor(open) : undefined} />
    </div>
  );
}

function ScenarioBuilder({ ai, runScenario }: { ai: AiSpendData; runScenario: ScenarioRunner }) {
  const models = ai.usage.map((u) => `${u.model}|${u.region}`);
  const [sel, setSel] = useState(models[0] ?? "");
  const [kind, setKind] = useState<"model-swap" | "routing" | "prompt-caching" | "batch">("model-swap");
  const [toModel, setToModel] = useState("");
  const [ratio, setRatio] = useState(30);
  const [result, setResult] = useState<ScenarioResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [model, region] = sel.split("|");
  // Cheaper same-family tiers first (the sensible default), then every other priced model.
  const targets = useMemo(() => {
    const preferred = cheaperSameFamily(model, region).map((m) => m.model);
    const rest = BEDROCK_PRICES.models
      .filter((m) => (m.regions.includes(region) || m.regions.includes("global")) && m.model !== model)
      .map((m) => m.model)
      .sort();
    return [...preferred, ...rest].filter((v, i, a) => a.indexOf(v) === i);
  }, [model, region]);
  if (!models.length) return null;
  const needsTarget = kind === "model-swap" || kind === "routing";
  const submit = async () => {
    setBusy(true);
    try {
      const body: ScenarioBodyInput = { kind, model, region };
      if (needsTarget) body.toModel = toModel || targets[0];
      if (kind === "routing") body.share = ratio / 100;
      if (kind === "prompt-caching") body.cacheHitRatio = ratio / 100;
      if (kind === "batch") body.eligibleShare = ratio / 100;
      const r = await runScenario(body);
      setResult(r.scenario ?? null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel" aria-labelledby="ai-scenarios">
      <h2 className="panel-title" id="ai-scenarios">What-if scenarios</h2>
      <form
        className="scenario-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label>
          Model in use
          <select value={sel} onChange={(e) => setSel(e.target.value)}>
            {models.map((m) => (
              <option key={m} value={m}>{m.replace("|", " · ")}</option>
            ))}
          </select>
        </label>
        <label>
          Scenario
          <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="model-swap">Swap model</option>
            <option value="routing">Route a share to a cheaper model</option>
            <option value="prompt-caching">Prompt caching</option>
            <option value="batch">Batch inference</option>
          </select>
        </label>
        {needsTarget && (
          <label>
            Target model
            <select value={toModel || targets[0] || ""} onChange={(e) => setToModel(e.target.value)}>
              {targets.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </label>
        )}
        {kind !== "model-swap" && (
          <label>
            {kind === "routing" ? "Share routed" : kind === "prompt-caching" ? "Cache-hit ratio" : "Batch-eligible share"} (%)
            <input type="number" min={0} max={100} value={ratio} onChange={(e) => setRatio(Number(e.target.value))} />
          </label>
        )}
        <button type="submit" className="button primary" disabled={busy}>{busy ? "Calculating…" : "Calculate"}</button>
      </form>
      {result && (
        <div className="scenario-result" role="status" aria-live="polite">
          {result.ok ? (
            <>
              <p>
                <strong className={result.monthlyDelta >= 0 ? "saving" : "error-text"}>
                  {result.monthlyDelta >= 0 ? "Saves" : "Costs"} {money(Math.abs(result.monthlyDelta), "USD")} / month
                </strong>{" "}
                ({money(Math.abs(result.annualDelta), "USD")} a year, {result.savingPercent}%) · list prices · confidence {pct(result.confidence)} · risk{" "}
                {result.risk}
              </p>
              <p className="muted small">
                {money(result.currentMonthly, "USD")} → {money(result.scenarioMonthly, "USD")} per month at list price.
              </p>
              <ul className="muted small">
                {result.assumptions.map((a) => (
                  <li key={a}>{a}</li>
                ))}
                {result.riskNote && <li>{result.riskNote}</li>}
              </ul>
            </>
          ) : (
            <p className="muted">{result.reason}</p>
          )}
        </div>
      )}
    </section>
  );
}

function InvocationLogsPanel({ logs, currency }: { logs: NonNullable<AiSpendData["invocationLogs"]>; currency: string }) {
  const tokensKept = logs.tokensLogged > 0 ? logs.tokensKept / logs.tokensLogged : 0;
  const linesKept = logs.parse.lines > 0 ? logs.parse.kept / logs.parse.lines : 0;
  const billMatch = logs.costEligible > 0 ? (logs.costEnriched + logs.costLeftover) / logs.costEligible : 0;
  const reasons = Object.entries(logs.passThrough).filter(([, v]) => v.rows > 0);
  return (
    <section className="panel" aria-labelledby="ai-invocation-logs">
      <h2 className="panel-title" id="ai-invocation-logs">Bedrock invocation-log enrichment</h2>
      <div className="stats">
        <div className="stat">
          <div className="stat-label">Split by request</div>
          <div className="stat-value">{money(logs.costEnriched, currency)}</div>
          <div className="muted small">of {money(logs.costTotal, currency)} billed Bedrock rows</div>
        </div>
        <div className="stat">
          <div className="stat-label">Bill match</div>
          <div className="stat-value">{pct(billMatch)}</div>
          <div className="muted small">{logs.rowsMatched} of {logs.rowsEligible} token cost rows had logged usage</div>
        </div>
        <div className="stat">
          <div className="stat-label">Tokens kept</div>
          <div className="stat-value">{pct(tokensKept)}</div>
          <div className="muted small">{tokens(logs.tokensKept)} of {tokens(logs.tokensLogged)} logged tokens joined a cost row</div>
        </div>
        <div className="stat">
          <div className="stat-label">Log lines kept</div>
          <div className="stat-value">{pct(linesKept)}</div>
          <div className="muted small">{tokens(logs.parse.kept)} of {tokens(logs.parse.lines)} lines</div>
        </div>
      </div>
      <div className="table-wrap">
        <table className="data-table">
          <caption className="muted small">Log destinations ({logs.mode === "auto" ? "discovered from the Bedrock logging configuration" : "configured"})</caption>
          <thead>
            <tr>
              <th scope="col">Account</th>
              <th scope="col">Region</th>
              <th scope="col">Bucket</th>
              <th scope="col">Status</th>
              <th scope="col" className="num">Objects read</th>
            </tr>
          </thead>
          <tbody>
            {logs.sources.map((src) => (
              <tr key={`${src.accountId}-${src.region}`}>
                <th scope="row">{src.accountId}</th>
                <td>{src.region}</td>
                <td>{src.bucket ? `s3://${src.bucket}${src.prefix ? `/${src.prefix}` : ""}` : "—"}</td>
                <td>
                  {src.status}
                  {src.detail ? <span className="muted small"> · {src.detail}</span> : null}
                </td>
                <td className="num">{src.objectsRead}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small">
        {money(logs.costLeftover, currency)} of matched rows is not covered by the logs (CloudWatch counted more tokens) and stays unattributed.
        {reasons.length > 0 && (
          <>
            {" "}Not split:{" "}
            {reasons.map(([k, v], i) => (
              <span key={k}>
                {i > 0 ? ", " : ""}
                {k.replace(/-/g, " ")} {money(v.cost, currency)} ({v.rows} row{v.rows === 1 ? "" : "s"})
              </span>
            ))}
            .
          </>
        )}
        {logs.pools.unverified > 0 && ` ${logs.pools.unverified} of ${logs.pools.verified + logs.pools.unverified} pools had no CloudWatch token count, so log coverage there is assumed complete.`}
        {logs.unknownLogModels.length > 0 && ` Unrecognised logged models: ${logs.unknownLogModels.map((m) => m.modelId).join(", ")}.`}{" "}
        {logs.note}
      </p>
    </section>
  );
}
