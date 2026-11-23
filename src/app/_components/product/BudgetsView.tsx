"use client";

import Link from "next/link";
import { useState } from "react";
import type { AwsBudgetView } from "@/lib/budgets/aws-budgets";
import { budgetScopeText, type BudgetEvaluation, type BudgetScopeKind, type SightlineBudget } from "@/lib/budgets/budgets";
import { money } from "./format";
import { useJson } from "./useJson";

interface BudgetsResponse {
  budgets: SightlineBudget[];
  evaluations: BudgetEvaluation[];
  source: string;
  warnings: string[];
  aws: AwsBudgetView[];
  awsStatus: string;
  demo: boolean;
}

const STATUS_LABEL = { ok: "On track", warn: "Alert threshold reached", "forecast-over": "Forecast over budget", over: "Over budget" } as const;
const KINDS: BudgetScopeKind[] = ["total", "module", "service", "account", "region", "tag", "vtag", "provider", "ai", "ai_model", "ai_developer", "ai_team", "ai_app", "ai_source", "filter"];
const KIND_LABEL: Partial<Record<BudgetScopeKind, string>> = {
  filter: "Filter expression",
  ai: "AI spend (all LLM vendors)",
  ai_model: "AI model",
  ai_developer: "AI developer",
  ai_team: "AI team",
  ai_app: "AI app",
  ai_source: "AI usage source",
};
const VALUELESS: BudgetScopeKind[] = ["total", "ai", "filter"];

function scopeText(b: SightlineBudget) {
  if (b.scope.kind === "total") return "All AWS cost";
  if (b.scope.kind === "ai") return "All AI spend (reconciled LLM usage)";
  if (b.scope.kind === "filter") return `Filter: ${b.scope.expression ?? ""}`;
  if (KIND_LABEL[b.scope.kind]) return `${KIND_LABEL[b.scope.kind]} = ${b.scope.values.join(", ")}`;
  if (b.scope.kind === "module") return `Module: ${b.scope.values.join(", ")}`;
  if (b.scope.kind === "vtag") return `Virtual tag = ${b.scope.values.join(", ")}`;
  if (b.scope.kind === "provider") return `Provider: ${b.scope.values.join(", ")}`;
  return `${b.scope.kind}${b.scope.tagKey ? ` ${b.scope.tagKey}` : ""} = ${b.scope.values.join(", ")}`;
}

function Bar({ e }: { e: BudgetEvaluation }) {
  const w = (v: number) => `${Math.min(100, Math.max(0, v))}%`;
  return (
    <div className="budget-bar" role="img" aria-label={`${e.percentUsed}% used, forecast ${e.forecastPercent}%`}>
      <div className="budget-forecast" style={{ width: w(e.forecastPercent) }} />
      <div className={`budget-actual status-${e.status}`} style={{ width: w(e.percentUsed) }} />
    </div>
  );
}

/** Sightline budgets (actual vs forecast) plus read-only AWS Budgets. */
export function BudgetsView() {
  const [demo, setDemo] = useState(false);
  const { data, error, loading, reload } = useJson<BudgetsResponse>(`/api/aws/budgets${demo ? "?demo=1" : ""}`);
  const [form, setForm] = useState({ name: "", amount: "", kind: "total" as BudgetScopeKind, values: "", tagKey: "", vtagId: "", expression: "", alertPercent: "80" });
  const vtags = useJson<{ virtualTags: { id: string; key: string }[] }>("/api/virtual-tags");
  const [formError, setFormError] = useState<string | null>(null);

  const submit = async () => {
    setFormError(null);
    const res = await fetch("/api/aws/budgets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: form.name,
        amount: Number(form.amount),
        alertPercent: Number(form.alertPercent),
        scope: { kind: form.kind, values: form.values.split(",").map((v) => v.trim()).filter(Boolean), tagKey: form.tagKey.trim() || undefined, vtagId: form.kind === "vtag" ? form.vtagId || undefined : undefined, expression: form.kind === "filter" ? form.expression : undefined },
      }),
    });
    if (!res.ok) {
      setFormError(((await res.json()) as { error?: string }).error ?? "Could not save");
      return;
    }
    setForm({ ...form, name: "", amount: "", values: "" });
    void reload();
  };
  const remove = async (id: string) => {
    await fetch(`/api/aws/budgets?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    void reload();
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>Budgets</h1>
        <p className="muted">Monthly budgets by module, service, account, region, tag, provider or AI spend (model, developer, team, app). The LLM module counts Bedrock from the AWS bill plus reconciled spend from your LLM vendors, each dollar once. The forecast is month-to-date actual plus the last 7 complete days&apos; run rate for the rest of the month. Budgets live in Sightline; nothing is created in AWS.</p>
      </header>
      <label className="small">
        <input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> Demo data
      </label>
      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}
      {loading && !data && <div className="empty-state">Loading…</div>}
      {data && (
        <>
          {data.demo && <div className="demo-banner">Demo budgets over fixture cost rows, not your account.</div>}
          {data.warnings.filter((w) => !w.startsWith("Demo data")).map((w) => (
            <div key={w} className="notice warn" role="note">
              {w}
            </div>
          ))}
          <section className="panel">
            <h2 className="panel-title">Sightline budgets</h2>
            {!data.budgets.length && <p className="muted small">No budgets yet. Add one below.</p>}
            {data.budgets.map((b) => {
              const e = data.evaluations.find((x) => x.budgetId === b.id);
              return (
                <article key={b.id} className="budget-card">
                  <div className="row">
                    <div>
                      <strong>{b.name}</strong> <span className="muted small" title={b.scope.kind === "filter" ? undefined : `As a filter: ${budgetScopeText(b.scope)}`}>{scopeText(b)}</span>
                    </div>
                    {!data.demo && (
                      <button type="button" className="link-button small" onClick={() => void remove(b.id)}>
                        Delete
                      </button>
                    )}
                  </div>
                  {e && (
                    <>
                      <Bar e={e} />
                      <p className="small">
                        <span className={`badge status-${e.status}`}>{STATUS_LABEL[e.status]}</span> {money(e.actual, e.currency)} of {money(b.amount, e.currency)} ({e.percentUsed}%) · forecast {money(e.forecast, e.currency)} ({e.forecastPercent}%)
                      </p>
                      <p className="muted small">{e.basis}</p>
                    </>
                  )}
                </article>
              );
            })}
          </section>
          {!data.demo && (
            <form
              className="panel cost-controls"
              aria-label="New budget"
              onSubmit={(ev) => {
                ev.preventDefault();
                void submit();
              }}
            >
              <label className="field">
                <span className="field-label">Name</span>
                <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </label>
              <label className="field">
                <span className="field-label">Monthly amount</span>
                <input required type="number" min="1" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
              </label>
              <label className="field">
                <span className="field-label">Scope</span>
                <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as BudgetScopeKind })}>
                  {KINDS.map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABEL[k] ?? k}
                    </option>
                  ))}
                </select>
              </label>
              {form.kind === "tag" && (
                <label className="field">
                  <span className="field-label">Tag key</span>
                  <input value={form.tagKey} onChange={(e) => setForm({ ...form, tagKey: e.target.value })} />
                </label>
              )}
              {form.kind === "vtag" && (
                <label className="field">
                  <span className="field-label">Virtual tag</span>
                  <select value={form.vtagId} onChange={(e) => setForm({ ...form, vtagId: e.target.value })}>
                    <option value="">Choose…</option>
                    {(vtags.data?.virtualTags ?? []).map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.key}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {form.kind === "filter" && (
                <label className="field" style={{ gridColumn: "1 / -1" }}>
                  <span className="field-label">
                    Filter expression <Link className="small" href="/docs/filter-language">Syntax</Link>
                  </span>
                  <input value={form.expression} spellCheck={false} style={{ maxWidth: "none" }} placeholder="costs.provider = 'aws' AND tags.team IN ('payments', 'orders')" onChange={(e) => setForm({ ...form, expression: e.target.value })} />
                </label>
              )}
              {!VALUELESS.includes(form.kind) && (
                <label className="field">
                  <span className="field-label">{form.kind === "module" ? "Module (aws or llm)" : form.kind === "provider" ? "Providers (AWS, custom provider or AI vendor names such as OpenAI, comma-separated)" : form.kind === "ai_model" ? "Models (e.g. gpt-4.1, claude-sonnet-4-5)" : "Values (comma-separated)"}</span>
                  <input value={form.values} onChange={(e) => setForm({ ...form, values: e.target.value })} />
                </label>
              )}
              <label className="field">
                <span className="field-label">Alert at (%)</span>
                <input type="number" min="1" max="100" value={form.alertPercent} onChange={(e) => setForm({ ...form, alertPercent: e.target.value })} />
              </label>
              <button type="submit" className="button primary">
                Add budget
              </button>
              {formError && (
                <div className="notice error" role="alert">
                  {formError}
                </div>
              )}
            </form>
          )}
          <section className="panel">
            <h2 className="panel-title">AWS Budgets (read-only)</h2>
            {data.awsStatus === "unavailable" && <p className="muted small">Not readable: grant budgets:ViewBudget to the Sightline role.</p>}
            {data.awsStatus === "ok" && !data.aws.length && <p className="muted small">No AWS Budgets in this account.</p>}
            {data.aws.length > 0 && (
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Type</th>
                    <th scope="col" className="num">Limit</th>
                    <th scope="col" className="num">Actual</th>
                    <th scope="col" className="num">Forecast</th>
                  </tr>
                </thead>
                <tbody>
                  {data.aws.map((b) => (
                    <tr key={b.name}>
                      <td>{b.name}</td>
                      <td className="small">
                        {b.type} · {b.timeUnit}
                      </td>
                      <td className="num">{b.limit === null ? "—" : money(b.limit, b.currency)}</td>
                      <td className="num">{b.actual === null ? "—" : `${money(b.actual, b.currency)}${b.percentUsed === null ? "" : ` (${b.percentUsed}%)`}`}</td>
                      <td className="num">{b.forecast === null ? "—" : money(b.forecast, b.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </div>
  );
}
