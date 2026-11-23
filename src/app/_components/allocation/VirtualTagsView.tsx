"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "@/app/_components/admin/api";
import { money } from "@/app/_components/product/format";
import type { VirtualTag, VtagCondition, VtagDim, VtagOp, VtagRule } from "@/lib/allocation/virtual-tags";
import { useLoadEffect } from "@/app/_components/product/hooks";
import { formatCondition } from "@/lib/filter-lang/syntax";

const DIMS: { v: VtagDim; label: string }[] = [
  { v: "account", label: "Account" },
  { v: "service", label: "Service" },
  { v: "region", label: "Region" },
  { v: "usage_type", label: "Usage type" },
  { v: "resource_id", label: "Resource ID (CUR only)" },
  { v: "tag", label: "Existing tag" },
  { v: "provider", label: "Provider (AWS, custom or AI vendor)" },
  { v: "ai_model", label: "AI model" },
  { v: "ai_developer", label: "AI developer" },
  { v: "ai_team", label: "AI team" },
  { v: "ai_app", label: "AI app" },
  { v: "ai_source", label: "AI usage source" },
];
const OPS: { v: VtagOp; label: string }[] = [
  { v: "in", label: "is one of" },
  { v: "not_in", label: "is not one of" },
  { v: "glob", label: "matches pattern (* ?)" },
  { v: "not_glob", label: "does not match pattern" },
];

/** A draft rule's conditions as a filter expression (display, and the starting point for "Edit as expression"). */
function draftRuleText(r: Draft["rules"][number]): string {
  return r.conditions
    .map((c) => ({ dim: c.dim, ...(c.dim === "tag" ? { tagKey: c.tagKey ?? "" } : {}), op: c.op, values: c.values.split(",").map((x) => x.trim()).filter(Boolean) }))
    .filter((c) => c.values.length)
    .map(formatCondition)
    .join(" AND ");
}

type Draft = { id?: string; key: string; description: string; defaultValue: string; backfill: boolean; effectiveFrom: string; rules: (Omit<VtagRule, "conditions"> & { conditions: (Omit<VtagCondition, "values"> & { values: string })[] })[] };

const blankRule = (): Draft["rules"][number] => ({ id: `r-${Math.random().toString(36).slice(2, 10)}`, value: "", conditions: [{ dim: "account", op: "in", values: "" }] });
const toDraft = (v?: VirtualTag): Draft =>
  v
    ? { id: v.id, key: v.key, description: v.description ?? "", defaultValue: v.defaultValue, backfill: v.backfill, effectiveFrom: v.effectiveFrom ?? "", rules: v.rules.map((r) => ({ ...r, conditions: r.conditions.map((c) => ({ ...c, values: c.values.join(", ") })) })) }
    : { key: "", description: "", defaultValue: "(unallocated)", backfill: true, effectiveFrom: "", rules: [blankRule()] };
const toBody = (d: Draft) => ({
  key: d.key,
  description: d.description,
  defaultValue: d.defaultValue,
  backfill: d.backfill,
  effectiveFrom: d.backfill ? undefined : d.effectiveFrom || undefined,
  rules: d.rules.map((r) => (r.filter !== undefined ? { id: r.id, value: r.value, filter: r.filter } : { id: r.id, value: r.value, conditions: r.conditions.map((c) => ({ dim: c.dim, tagKey: c.dim === "tag" ? c.tagKey : undefined, op: c.op, values: c.values.split(",").map((x) => x.trim()).filter(Boolean) })) })),
});

interface Preview {
  currency: string;
  total: number;
  source: string;
  values: { value: string; cost: number; share: number }[];
  rules: { id: string; value: string; cost: number }[];
  unmatched: number;
  beforeRules: number;
  warnings: string[];
}

/** Virtual tags: ordered rules (first match wins), live preview, backfill. */
export function VirtualTagsView() {
  const [list, setList] = useState<VirtualTag[]>([]);
  const [d, setD] = useState<Draft | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [demo, setDemo] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = async () => setList((await api<{ virtualTags: VirtualTag[] }>("/api/virtual-tags")).virtualTags);
  useLoadEffect(() => load().catch((e: Error) => setMsg({ ok: false, text: e.message })), []);

  const setRule = (i: number, patch: Partial<Draft["rules"][number]>) => d && setD({ ...d, rules: d.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const setCond = (i: number, k: number, patch: Partial<Draft["rules"][number]["conditions"][number]>) =>
    d && setRule(i, { conditions: d.rules[i]!.conditions.map((c, j) => (j === k ? { ...c, ...patch } : c)) });
  const move = (i: number, dir: -1 | 1) => {
    if (!d) return;
    const rules = [...d.rules];
    const j = i + dir;
    if (j < 0 || j >= rules.length) return;
    [rules[i], rules[j]] = [rules[j]!, rules[i]!];
    setD({ ...d, rules });
  };

  const save = async () => {
    if (!d) return;
    setMsg(null);
    try {
      const r = await api<{ virtualTag: VirtualTag }>(d.id ? `/api/virtual-tags/${d.id}` : "/api/virtual-tags", { method: d.id ? "PUT" : "POST", body: toBody(d) });
      await load();
      setD(toDraft(r.virtualTag));
      setMsg({ ok: true, text: d.backfill ? "Saved. Rules apply to all history (backfilled)." : `Saved. Rules apply from ${r.virtualTag.effectiveFrom}.` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const remove = async () => {
    if (!d?.id || !window.confirm(`Delete virtual tag "${d.key}"?`)) return;
    try {
      await api(`/api/virtual-tags/${d.id}`, { method: "DELETE" });
      setD(null);
      setPreview(null);
      await load();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const runPreview = async () => {
    if (!d) return;
    setBusy(true);
    setMsg(null);
    try {
      setPreview(await api<Preview>(`/api/virtual-tags/preview${demo ? "?demo=1" : ""}`, { method: "POST", body: toBody(d) }));
    } catch (e) {
      setPreview(null);
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <header className="page-head row">
        <div>
          <h1>Virtual tags</h1>
          <p className="muted">Map accounts, services, regions, usage types, resource IDs and existing tags to your own dimension (team, product, cost centre) without retagging anything in AWS. Rules run top to bottom; the first match wins.</p>
        </div>
        <button type="button" className="button primary" onClick={() => { setD(toDraft()); setPreview(null); }}>
          New virtual tag
        </button>
      </header>
      {msg && <div className={msg.ok ? "notice" : "notice error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}

      <section className="panel">
        <h2 className="panel-title">Your virtual tags</h2>
        {list.length ? (
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Key</th>
                <th scope="col" className="num">Rules</th>
                <th scope="col">History</th>
                <th scope="col">Updated</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {list.map((v) => (
                <tr key={v.id}>
                  <td>{v.key}</td>
                  <td className="num">{v.rules.length}</td>
                  <td>{v.backfill ? "All history" : `From ${v.effectiveFrom}`}</td>
                  <td className="small muted">{v.updatedAt.slice(0, 10)} · {v.updatedBy}</td>
                  <td>
                    <button type="button" className="link-button small" onClick={() => { setD(toDraft(v)); setPreview(null); }}>Edit</button>{" "}
                    <a className="small" href={`/aws/costs?groupBy=vtag&vtag=${v.id}`}>Explore</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted small">None yet. Example: Team = payments when account is 123456789012, or tag team is payments, or resource ID matches arn:aws:rds:*:db:payments-*.</p>
        )}
      </section>

      {d && (
        <section className="panel" aria-label="Edit virtual tag">
          <h2 className="panel-title">{d.id ? `Edit "${d.key}"` : "New virtual tag"}</h2>
          <div className="cost-controls">
            <label className="field">
              <span className="field-label">Key</span>
              <input value={d.key} onChange={(e) => setD({ ...d, key: e.target.value })} placeholder="Team" />
            </label>
            <label className="field">
              <span className="field-label">Value when no rule matches</span>
              <input value={d.defaultValue} onChange={(e) => setD({ ...d, defaultValue: e.target.value })} />
            </label>
            <label className="small">
              <input type="checkbox" checked={d.backfill} onChange={(e) => setD({ ...d, backfill: e.target.checked })} /> Backfill: apply rules to all history
            </label>
            {!d.backfill && (
              <label className="field">
                <span className="field-label">Apply from</span>
                <input type="date" value={d.effectiveFrom} onChange={(e) => setD({ ...d, effectiveFrom: e.target.value })} />
              </label>
            )}
          </div>
          <ol className="rule-list">
            {d.rules.map((r, i) => (
              <li key={r.id} className="rule">
                <div className="wizard-row">
                  <strong>Rule {i + 1}</strong>
                  <label className="field inline">
                    <span className="field-label">Value</span>
                    <input value={r.value} onChange={(e) => setRule(i, { value: e.target.value })} placeholder="payments" />
                  </label>
                  <button type="button" className="link-button small" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move rule ${i + 1} up`}>↑</button>
                  <button type="button" className="link-button small" onClick={() => move(i, 1)} disabled={i === d.rules.length - 1} aria-label={`Move rule ${i + 1} down`}>↓</button>
                  <button type="button" className="link-button small" onClick={() => setD({ ...d, rules: d.rules.filter((_, j) => j !== i) })}>Remove rule</button>
                  {preview && <span className="small muted">{money(preview.rules.find((x) => x.id === r.id)?.cost ?? 0, preview.currency)} matched</span>}
                </div>
                {r.filter !== undefined ? (
                  <div className="wizard-row">
                    <label className="field" style={{ flex: 1 }}>
                      <span className="field-label">
                        When (filter expression, one AND group) <Link className="small" href="/docs/filter-language">Syntax</Link>
                      </span>
                      <input value={r.filter} spellCheck={false} style={{ maxWidth: "none" }} onChange={(e) => setRule(i, { filter: e.target.value })} aria-label="Rule filter expression" placeholder="costs.service = 'AmazonEC2' AND tags.team LIKE 'pay%'" />
                    </label>
                    <button type="button" className="link-button small" onClick={() => setRule(i, { filter: undefined })} title="Saved conditions are used; unsaved expression edits are discarded">
                      Edit as conditions
                    </button>
                  </div>
                ) : (
                  <p className="small muted">
                    As a filter: <code>{draftRuleText(r) || "(add values)"}</code>{" "}
                    <button type="button" className="link-button small" onClick={() => setRule(i, { filter: draftRuleText(r) })}>
                      Edit as expression
                    </button>
                  </p>
                )}
                {r.filter === undefined && r.conditions.map((c, k) => (
                  <div key={k} className="wizard-row">
                    <span className="small muted">{k === 0 ? "When" : "and"}</span>
                    <select value={c.dim} onChange={(e) => setCond(i, k, { dim: e.target.value as VtagDim })} aria-label="Dimension">
                      {DIMS.map((x) => <option key={x.v} value={x.v}>{x.label}</option>)}
                    </select>
                    {c.dim === "tag" && <input value={c.tagKey ?? ""} onChange={(e) => setCond(i, k, { tagKey: e.target.value })} placeholder="tag key" aria-label="Tag key" />}
                    <select value={c.op} onChange={(e) => setCond(i, k, { op: e.target.value as VtagOp })} aria-label="Operator">
                      {OPS.map((x) => <option key={x.v} value={x.v}>{x.label}</option>)}
                    </select>
                    <input value={c.values} onChange={(e) => setCond(i, k, { values: e.target.value })} placeholder={c.op === "glob" || c.op === "not_glob" ? "i-*, arn:aws:rds:*:db:pay-*" : "comma-separated"} aria-label="Values" />
                    <button type="button" className="link-button small" onClick={() => setRule(i, { conditions: r.conditions.filter((_, j) => j !== k) })} disabled={r.conditions.length === 1}>Remove</button>
                  </div>
                ))}
                {r.filter === undefined && <button type="button" className="link-button small" onClick={() => setRule(i, { conditions: [...r.conditions, { dim: "service", op: "in", values: "" }] })}>+ condition</button>}
              </li>
            ))}
          </ol>
          <div className="wizard-row">
            <button type="button" className="button" onClick={() => setD({ ...d, rules: [...d.rules, blankRule()] })}>Add rule</button>
            <button type="button" className="button" onClick={() => void runPreview()} disabled={busy}>{busy ? "Previewing…" : "Preview (last 30 days)"}</button>
            <label className="small"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> Preview on demo data</label>
            <button type="button" className="button primary" onClick={() => void save()}>Save</button>
            {d.id && <button type="button" className="button danger" onClick={() => void remove()}>Delete</button>}
          </div>
          {preview && (
            <div className="panel" aria-live="polite">
              <h3 className="panel-title">Preview: {money(preview.total, preview.currency)} over 30 days ({preview.source === "fixture" ? "demo data" : preview.source})</h3>
              {preview.warnings.filter((w) => !w.startsWith("Demo data")).map((w) => <div key={w} className="notice warn">{w}</div>)}
              <table className="data-table">
                <thead><tr><th scope="col">Value</th><th scope="col" className="num">Cost</th><th scope="col" className="num">Share</th></tr></thead>
                <tbody>
                  {preview.values.map((v) => (
                    <tr key={v.value}><td>{v.value}</td><td className="num">{money(v.cost, preview.currency)}</td><td className="num">{(v.share * 100).toFixed(1)}%</td></tr>
                  ))}
                </tbody>
              </table>
              <p className="muted small">Unmatched: {money(preview.unmatched, preview.currency)} (goes to &quot;{d.defaultValue}&quot;).</p>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
