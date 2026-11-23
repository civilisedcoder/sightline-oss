"use client";

import { useState } from "react";
import { api } from "@/app/_components/admin/api";
import { money } from "@/app/_components/product/format";
import type { AllocationPolicy, ShowbackResult, SplitMethod } from "@/lib/allocation/showback";
import type { VirtualTag } from "@/lib/allocation/virtual-tags";
import { useKeyedFetch, useLoadEffect } from "@/app/_components/product/hooks";

type Result = ShowbackResult & { source: string; warnings: string[]; vtagKey: string };
const lastMonth = () => {
  const n = new Date();
  const end = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1));
  const start = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() - 1, 1));
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
};
const split = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

/** Showback: direct cost per team plus shared pools split even / proportional / fixed %. */
export function ShowbackView({ embedId }: { embedId?: string }) {
  const [policies, setPolicies] = useState<AllocationPolicy[]>([]);
  const [vtags, setVtags] = useState<VirtualTag[]>([]);
  const [sel, setSel] = useState(embedId ?? "");
  const [range, setRange] = useState(lastMonth);
  const [demo, setDemo] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [edit, setEdit] = useState<{ id?: string; name: string; vtagId: string; teams: string; pools: { name: string; values: string; method: SplitMethod; targets: string; percentages: string }[] } | null>(null);

  const load = async () => {
    const [p, v] = await Promise.all([api<{ policies: AllocationPolicy[] }>("/api/allocation"), api<{ virtualTags: VirtualTag[] }>("/api/virtual-tags")]);
    setPolicies(p.policies);
    setVtags(v.virtualTags);
    if (!sel && p.policies[0]) setSel(p.policies[0].id);
  };
  useLoadEffect(() => load().catch((e: Error) => setMsg({ ok: false, text: e.message })), []);
  const qs = `start=${range.start}&end=${range.end}${demo ? "&demo=1" : ""}`;
  const { data: res, error: resErr } = useKeyedFetch<Result>(sel ? `/api/allocation/${sel}/showback?${qs}` : null);

  const startEdit = (p?: AllocationPolicy) =>
    setEdit(
      p
        ? { id: p.id, name: p.name, vtagId: p.vtagId, teams: p.teams.map((t) => [t.value, t.costCentre ?? "", t.owner ?? ""].join(" | ")).join("\n"), pools: p.sharedPools.map((s) => ({ name: s.name, values: s.values.join(", "), method: s.method, targets: (s.targets ?? []).join(", "), percentages: Object.entries(s.percentages ?? {}).map(([k, v]) => `${k}=${v}`).join(", ") })) }
        : { name: "", vtagId: vtags[0]?.id ?? "", teams: "", pools: [] }
    );
  const save = async () => {
    if (!edit) return;
    setMsg(null);
    const body = {
      name: edit.name,
      vtagId: edit.vtagId,
      teams: edit.teams.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
        const [value, costCentre, owner] = l.split("|").map((x) => x.trim());
        return { value, costCentre, owner };
      }),
      sharedPools: edit.pools.map((p) => ({
        name: p.name,
        values: split(p.values),
        method: p.method,
        targets: split(p.targets),
        percentages: p.method === "fixed" ? Object.fromEntries(split(p.percentages).map((kv) => { const i = kv.lastIndexOf("="); return [kv.slice(0, i).trim(), Number(kv.slice(i + 1))]; })) : undefined,
      })),
    };
    try {
      const r = await api<{ policy: AllocationPolicy }>(edit.id ? `/api/allocation/${edit.id}` : "/api/allocation", { method: edit.id ? "PUT" : "POST", body });
      setEdit(null);
      await load();
      setSel(r.policy.id);
      setMsg({ ok: true, text: "Saved." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const remove = async () => {
    if (!edit?.id || !window.confirm("Delete this allocation policy?")) return;
    await api(`/api/allocation/${edit.id}`, { method: "DELETE" }).catch((e: Error) => setMsg({ ok: false, text: e.message }));
    setEdit(null);
    setSel("");
    await load();
  };

  const table = res && (
    <>
      {res.source === "fixture" && <div className="demo-banner">Demo data.</div>}
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">Team ({res.vtagKey})</th>
            <th scope="col">Cost centre</th>
            <th scope="col" className="num">Direct</th>
            {res.pools.map((p) => <th key={p.id} scope="col" className="num">{p.name} ({p.method})</th>)}
            <th scope="col" className="num">Total</th>
          </tr>
        </thead>
        <tbody>
          {res.lines.map((l) => (
            <tr key={l.team}>
              <td>{l.team}</td>
              <td>{l.costCentre ?? "—"}</td>
              <td className="num">{money(l.direct, res.currency)}</td>
              {res.pools.map((p) => <td key={p.id} className="num">{money(l.shared[p.name] ?? 0, res.currency)}</td>)}
              <td className="num"><strong>{money(l.total, res.currency)}</strong></td>
            </tr>
          ))}
          {res.unassigned.map((u) => (
            <tr key={u.value} className="muted">
              <td colSpan={2}>Unassigned: {u.value}</td>
              <td className="num">{money(u.cost, res.currency)}</td>
              {res.pools.map((p) => <td key={p.id} />)}
              <td className="num">{money(u.cost, res.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted">
        Total {money(res.total, res.currency)} · {res.reconciled ? "reconciles to the cent" : "does not reconcile"} · {res.start} to {res.end} (end exclusive)
      </p>
    </>
  );
  if (embedId) return table ?? <p className="muted small">Loading…</p>;

  return (
    <div className="page">
      <header className="page-head row">
        <div>
          <h1>Showback</h1>
          <p className="muted">Cost per team or cost centre from a virtual tag, with shared costs (platform, support, networking) split evenly, in proportion to direct spend, or by fixed percentages. Every cent is accounted for.</p>
        </div>
        <button type="button" className="button primary" onClick={() => startEdit()} disabled={!vtags.length}>New policy</button>
      </header>
      {!vtags.length && <div className="notice">Create a virtual tag (e.g. Team) first: <a href="/aws/virtual-tags">Virtual tags</a>.</div>}
      {msg && <div className={msg.ok ? "notice" : "notice error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
      {resErr && <div className="notice error" role="alert">{resErr}</div>}
      <section className="panel cost-controls">
        <label className="field">
          <span className="field-label">Policy</span>
          <select value={sel} onChange={(e) => setSel(e.target.value)}>
            <option value="">Choose…</option>
            {policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <label className="field"><span className="field-label">From</span><input type="date" value={range.start} onChange={(e) => setRange({ ...range, start: e.target.value })} /></label>
        <label className="field"><span className="field-label">To (exclusive)</span><input type="date" value={range.end} onChange={(e) => setRange({ ...range, end: e.target.value })} /></label>
        <label className="small"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} /> Demo data</label>
        {sel && (
          <div className="wizard-row">
            <a className="button" href={`/api/allocation/${sel}/showback?${qs}&format=csv`} download>Export CSV</a>
            <button type="button" className="button" onClick={() => startEdit(policies.find((p) => p.id === sel))}>Edit policy</button>
          </div>
        )}
      </section>
      {sel && <section className="panel">{table ?? <p className="muted small">Loading…</p>}</section>}
      {edit && (
        <section className="panel" aria-label="Edit policy">
          <h2 className="panel-title">{edit.id ? "Edit policy" : "New policy"}</h2>
          <div className="cost-controls">
            <label className="field"><span className="field-label">Name</span><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <label className="field">
              <span className="field-label">Virtual tag</span>
              <select value={edit.vtagId} onChange={(e) => setEdit({ ...edit, vtagId: e.target.value })}>
                {vtags.map((v) => <option key={v.id} value={v.id}>{v.key}</option>)}
              </select>
            </label>
          </div>
          <label className="field">
            <span className="field-label">Teams, one per line: value | cost centre | owner</span>
            <textarea rows={5} value={edit.teams} onChange={(e) => setEdit({ ...edit, teams: e.target.value })} placeholder={"payments | CC-100 | alice@example.com\nsearch | CC-200"} />
          </label>
          {edit.pools.map((p, i) => {
            const set = (patch: Partial<typeof p>) => setEdit({ ...edit, pools: edit.pools.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
            return (
              <div key={i} className="cost-controls">
                <label className="field"><span className="field-label">Shared pool</span><input value={p.name} onChange={(e) => set({ name: e.target.value })} placeholder="Platform" /></label>
                <label className="field"><span className="field-label">Virtual tag values in the pool</span><input value={p.values} onChange={(e) => set({ values: e.target.value })} placeholder="shared, (unallocated)" /></label>
                <label className="field">
                  <span className="field-label">Split</span>
                  <select value={p.method} onChange={(e) => set({ method: e.target.value as SplitMethod })}>
                    <option value="even">Evenly</option><option value="proportional">In proportion to direct cost</option><option value="fixed">Fixed %</option>
                  </select>
                </label>
                {p.method === "fixed" ? (
                  <label className="field"><span className="field-label">Percentages (team=%, total 100)</span><input value={p.percentages} onChange={(e) => set({ percentages: e.target.value })} placeholder="payments=60, search=40" /></label>
                ) : (
                  <label className="field"><span className="field-label">Teams sharing (blank = all)</span><input value={p.targets} onChange={(e) => set({ targets: e.target.value })} /></label>
                )}
                <button type="button" className="link-button small" onClick={() => setEdit({ ...edit, pools: edit.pools.filter((_, j) => j !== i) })}>Remove pool</button>
              </div>
            );
          })}
          <div className="wizard-row">
            <button type="button" className="button" onClick={() => setEdit({ ...edit, pools: [...edit.pools, { name: "", values: "", method: "proportional", targets: "", percentages: "" }] })}>Add shared pool</button>
            <button type="button" className="button primary" onClick={() => void save()}>Save</button>
            <button type="button" className="button" onClick={() => setEdit(null)}>Cancel</button>
            {edit.id && <button type="button" className="button danger" onClick={() => void remove()}>Delete</button>}
          </div>
        </section>
      )}
    </div>
  );
}
