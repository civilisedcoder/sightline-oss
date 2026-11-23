"use client";

import { useEffect, useState } from "react";
import { api } from "@/app/_components/admin/api";
import { money } from "@/app/_components/product/format";
import type { K8sCostResult } from "@/lib/k8s/allocation";
import type { ReconcileResult } from "@/lib/k8s/reconcile";
import type { K8sCluster, K8sGroup } from "@/lib/k8s/types";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import type { ShowbackResult } from "@/lib/allocation/showback";
import { useKeyedFetch } from "@/app/_components/product/hooks";

type ClusterRef = Pick<K8sCluster, "id" | "name"> & Partial<K8sCluster>;
const last = (days: number) => {
  const n = new Date();
  const end = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
  return { start: new Date(end.getTime() - days * 86_400_000).toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
};

function useClusters() {
  const [clusters, setClusters] = useState<ClusterRef[]>([]);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    api<{ clusters: ClusterRef[] }>("/api/k8s/clusters").then((r) => setClusters(r.clusters), () => setClusters([]));
  }, [reload]);
  return { clusters, reload: () => setReload((n) => n + 1) };
}

function Controls(p: { clusters: ClusterRef[]; cluster: string; setCluster: (v: string) => void; range: { start: string; end: string }; setRange: (r: { start: string; end: string }) => void; demo: boolean; setDemo: (v: boolean) => void; children?: React.ReactNode }) {
  return (
    <section className="panel cost-controls">
      {!p.demo && (
        <label className="field">
          <span className="field-label">Cluster</span>
          <select value={p.cluster} onChange={(e) => p.setCluster(e.target.value)}>
            {p.clusters.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </label>
      )}
      <label className="field"><span className="field-label">From</span><input type="date" value={p.range.start} onChange={(e) => p.setRange({ ...p.range, start: e.target.value })} /></label>
      <label className="field"><span className="field-label">To (exclusive)</span><input type="date" value={p.range.end} onChange={(e) => p.setRange({ ...p.range, end: e.target.value })} /></label>
      {p.children}
      <label className="small"><input type="checkbox" checked={p.demo} onChange={(e) => p.setDemo(e.target.checked)} /> Demo data</label>
    </section>
  );
}

function useQuery<T>(path: string, params: Record<string, string | undefined>, enabled: boolean) {
  const qs = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => Boolean(e[1]))).toString();
  const { data: res, error: err } = useKeyedFetch<T>(enabled ? `${path}?${qs}` : null);
  return { res, err };
}

function useCommon() {
  const { clusters, reload } = useClusters();
  const [clusterChoice, setCluster] = useState("");
  const [range, setRange] = useState(() => last(14));
  const [demoChoice, setDemo] = useState<boolean | null>(null);
  // Defaults derived from the cluster list until the user picks: the first cluster, demo data when none.
  const cluster = clusterChoice || clusters[0]?.id || "";
  const demo = demoChoice ?? !clusters.length;
  const params = { cluster: demo ? undefined : cluster || undefined, start: range.start, end: range.end, demo: demo ? "1" : undefined };
  return { clusters, reload, cluster, setCluster, range, setRange, demo, setDemo, params, ready: demo || Boolean(cluster) };
}

type CostsRes = K8sCostResult & { currency: string; demo: boolean; labelKeys: string[]; sharedNamespaces: string[]; virtualTag?: { key: string; values: { value: string; cost: number }[] }; showback?: ShowbackResult };

/** Cost per namespace / workload / label with idle and shared cost, plus virtual tag and showback views. */
export function KubernetesCostsView() {
  const c = useCommon();
  const [groupBy, setGroupBy] = useState<K8sGroup>("namespace");
  const [labelKey, setLabelKey] = useState("");
  const [idle, setIdle] = useState<"separate" | "share">("separate");
  const [shared, setShared] = useState<"separate" | "proportional">("separate");
  const [vtags, setVtags] = useState<{ id: string; key: string }[]>([]);
  const [policies, setPolicies] = useState<{ id: string; name: string }[]>([]);
  const [vtag, setVtag] = useState("");
  const [policy, setPolicy] = useState("");
  useEffect(() => {
    api<{ virtualTags: { id: string; key: string }[] }>("/api/virtual-tags").then((r) => setVtags(r.virtualTags), () => undefined);
    api<{ policies: { id: string; name: string }[] }>("/api/allocation").then((r) => setPolicies(r.policies ?? []), () => undefined);
  }, []);
  const { res, err } = useQuery<CostsRes>("/api/k8s/costs", { ...c.params, groupBy, labelKey: groupBy === "label" ? labelKey || undefined : undefined, idle, shared, vtag: vtag || undefined, policy: policy || undefined }, c.ready && (groupBy !== "label" || Boolean(labelKey)));
  const cur = res?.currency ?? "USD";
  return (
    <div className="page">
      <header className="page-head">
        <h1>Kubernetes cost allocation</h1>
        <p className="muted">Cost per namespace, workload and label from OpenCost running in your cluster. Idle node capacity and shared platform namespaces are shown as their own rows or spread in proportion to cost. Sightline only reads OpenCost; it never touches the cluster.</p>
      </header>
      <Controls {...c}>
        <label className="field">
          <span className="field-label">Group by</span>
          <select value={groupBy} onChange={(e) => setGroupBy(e.target.value as K8sGroup)}>
            <option value="namespace">Namespace</option>
            <option value="workload">Workload</option>
            <option value="label">Label</option>
            <option value="controller_kind">Controller kind</option>
            <option value="cluster">Cluster</option>
          </select>
        </label>
        {groupBy === "label" && (
          <label className="field">
            <span className="field-label">Label key</span>
            <select value={labelKey} onChange={(e) => setLabelKey(e.target.value)}>
              <option value="">Choose…</option>
              {(res?.labelKeys ?? []).map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
          </label>
        )}
        <label className="field">
          <span className="field-label">Idle cost</span>
          <select value={idle} onChange={(e) => setIdle(e.target.value as "separate" | "share")}><option value="separate">Own row</option><option value="share">Spread proportionally</option></select>
        </label>
        <label className="field">
          <span className="field-label">Shared namespaces</span>
          <select value={shared} onChange={(e) => setShared(e.target.value as "separate" | "proportional")}><option value="separate">Own row</option><option value="proportional">Spread proportionally</option></select>
        </label>
        <label className="field">
          <span className="field-label">Virtual tag</span>
          <select value={vtag} onChange={(e) => setVtag(e.target.value)}><option value="">None</option>{vtags.map((v) => <option key={v.id} value={v.id}>{v.key}</option>)}</select>
        </label>
        <label className="field">
          <span className="field-label">Showback policy</span>
          <select value={policy} onChange={(e) => setPolicy(e.target.value)}><option value="">None</option>{policies.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        </label>
      </Controls>
      {err && <div className="notice error" role="alert">{err}</div>}
      {res && (
        <>
          {res.demo && <div className="demo-banner">Demo data (cluster demo-eks).</div>}
          <div className="stats">
            <div className="stat stat-hero"><div className="stat-label">Cluster cost</div><div className="stat-value">{money(res.total, cur)}</div></div>
            <div className="stat"><div className="stat-label">Idle</div><div className="stat-value">{money(res.idleTotal, cur)}</div><div className="muted small">{Math.round(res.idleShare * 100)}% of cluster cost</div></div>
            <div className="stat"><div className="stat-label">Shared namespaces</div><div className="stat-value">{money(res.sharedTotal, cur)}</div><div className="muted small">{res.sharedNamespaces.join(", ") || "none"}</div></div>
          </div>
          <table className="data-table">
            <thead><tr><th scope="col">{groupBy === "label" ? labelKey : groupBy.replace("_", " ")}</th><th scope="col">Direct</th><th scope="col">Idle</th><th scope="col">Shared</th><th scope="col">Total</th><th scope="col">CPU</th><th scope="col">RAM</th><th scope="col">Other</th></tr></thead>
            <tbody>
              {res.rows.map((r) => (
                <tr key={r.group}><td>{r.group}</td><td>{money(r.direct, cur)}</td><td>{money(r.idle, cur)}</td><td>{money(r.shared, cur)}</td><td><strong>{money(r.total, cur)}</strong></td><td>{money(r.cpuCost, cur)}</td><td>{money(r.ramCost, cur)}</td><td>{money(r.otherCost, cur)}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="small muted">{res.reconciled ? "Rows add up exactly to the cluster total." : "Rows don't add up to the cluster total; please report this."}</p>
          {res.virtualTag && (
            <section className="panel">
              <h2>Virtual tag: {res.virtualTag.key}</h2>
              <p className="small muted">Rules can match <code>k8s:namespace</code>, <code>k8s:workload</code>, <code>k8s:cluster</code> and <code>k8s:label:&lt;key&gt;</code> as tag keys.</p>
              <table className="data-table"><tbody>{res.virtualTag.values.map((v) => <tr key={v.value}><td>{v.value}</td><td>{money(v.cost, cur)}</td></tr>)}</tbody></table>
            </section>
          )}
          {res.showback && (
            <section className="panel">
              <h2>Showback</h2>
              <table className="data-table">
                <thead><tr><th scope="col">Team</th><th scope="col">Direct</th><th scope="col">Shared</th><th scope="col">Total</th></tr></thead>
                <tbody>
                  {res.showback.lines.map((l) => <tr key={l.team}><td>{l.team}</td><td>{money(l.direct, cur)}</td><td>{money(l.sharedTotal, cur)}</td><td><strong>{money(l.total, cur)}</strong></td></tr>)}
                  {res.showback.unassigned.map((u) => <tr key={`u-${u.value}`}><td className="muted">{u.value} (unassigned)</td><td>{money(u.cost, cur)}</td><td>—</td><td>{money(u.cost, cur)}</td></tr>)}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** Request-vs-usage rightsizing opportunities. */
export function KubernetesRightsizingView() {
  const c = useCommon();
  const { res, err } = useQuery<{ demo: boolean; opportunities: CostOpportunity[]; totalMonthlySaving: number }>("/api/k8s/rightsizing", c.params, c.ready);
  return (
    <div className="page">
      <header className="page-head">
        <h1>Kubernetes rightsizing</h1>
        <p className="muted">Workloads whose CPU or memory requests are well above what they use. Recommended request = peak usage × 1.3. Savings are realised when the autoscaler packs pods onto fewer nodes. Sightline never changes workloads.</p>
      </header>
      <Controls {...c} />
      {err && <div className="notice error" role="alert">{err}</div>}
      {res && (
        <>
          {res.demo && <div className="demo-banner">Demo data (cluster demo-eks).</div>}
          <div className="stats"><div className="stat stat-hero"><div className="stat-label">Potential saving / month</div><div className="stat-value">{money(res.totalMonthlySaving)}</div><div className="muted small">{res.opportunities.length} workload(s)</div></div></div>
          <table className="data-table">
            <thead><tr><th scope="col">Workload</th><th scope="col">Change</th><th scope="col">Saving / month</th><th scope="col">Confidence</th><th scope="col">Risk</th></tr></thead>
            <tbody>
              {res.opportunities.map((o) => (
                <tr key={o.id}>
                  <td>{o.resource.id}</td>
                  <td className="small">{typeof o.evidence[0] === "string" ? o.evidence[0] : o.evidence[0]?.summary}</td>
                  <td><strong>{money(o.economics.estimatedMonthlySaving, o.economics.currency)}</strong> <span className="muted small">of {money(o.economics.currentMonthlyCost, o.economics.currency)}</span></td>
                  <td>{Math.round(o.analysis.confidence * 100)}%</td>
                  <td>{o.analysis.risk}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

/** OpenCost vs the EKS lines on the bill. */
export function KubernetesReconcileView() {
  const c = useCommon();
  const [metric, setMetric] = useState("unblended");
  const { res, err } = useQuery<ReconcileResult & { demo: boolean }>("/api/k8s/reconcile", { ...c.params, metric }, c.ready);
  const cur = res?.currency ?? "USD";
  return (
    <div className="page">
      <header className="page-head">
        <h1>Bill reconciliation</h1>
        <p className="muted">Compares OpenCost&apos;s cluster total with billed EC2/EBS lines tagged with the cluster name, and shows the EKS control plane separately (OpenCost doesn&apos;t price it).</p>
      </header>
      <Controls {...c}>
        <label className="field"><span className="field-label">Bill metric</span><select value={metric} onChange={(e) => setMetric(e.target.value)}><option value="unblended">Unblended</option><option value="amortized">Amortized</option><option value="net_amortized">Net amortized</option></select></label>
      </Controls>
      {err && <div className="notice error" role="alert">{err}</div>}
      {res && (
        <>
          {res.demo && <div className="demo-banner">Demo data (cluster demo-eks).</div>}
          <div className="stats">
            <div className="stat stat-hero"><div className="stat-label">OpenCost / bill (nodes)</div><div className="stat-value">{res.ratio === null ? "—" : `${Math.round(res.ratio * 1000) / 10}%`}</div><div className="muted small">{res.status}</div></div>
            <div className="stat"><div className="stat-label">OpenCost total</div><div className="stat-value">{money(res.opencost.total, cur)}</div><div className="muted small">idle {money(res.opencost.idle, cur)}</div></div>
            <div className="stat"><div className="stat-label">Billed nodes</div><div className="stat-value">{money(res.bill.nodes, cur)}</div><div className="muted small">source: {res.source}</div></div>
            <div className="stat"><div className="stat-label">EKS control plane</div><div className="stat-value">{money(res.bill.controlPlane, cur)}</div></div>
          </div>
          <table className="data-table"><thead><tr><th scope="col">Usage type</th><th scope="col">Billed</th></tr></thead><tbody>{res.bill.byUsageType.map((u) => <tr key={u.usageType}><td>{u.usageType}</td><td>{money(u.cost, cur)}</td></tr>)}</tbody></table>
          {res.notes.map((n) => <p key={n} className="small muted">{n}</p>)}
          {res.warnings.map((w) => <p key={w} className="small">{w}</p>)}
        </>
      )}
    </div>
  );
}

/** Admin: connect clusters (OpenCost URL only; no Kubernetes credentials). */
export function KubernetesSettingsView() {
  const { clusters, reload } = useClusters();
  const [f, setF] = useState({ name: "", url: "", eksClusterName: "", accountId: "", region: "", sharedNamespaces: "kube-system", nodeTagKey: "eks:cluster-name" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = async () => {
    setMsg(null);
    try {
      await api("/api/k8s/clusters", { method: "POST", body: { ...f, sharedNamespaces: f.sharedNamespaces.split(",").map((s) => s.trim()).filter(Boolean) } });
      setMsg({ ok: true, text: "Cluster added." });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  };
  const test = async (id: string) => {
    setMsg(null);
    try {
      const r = await api<{ ok: boolean; allocations?: number; namespaces?: number; error?: string }>(`/api/k8s/clusters/${id}/test`, { method: "POST" });
      setMsg(r.ok ? { ok: true, text: `OpenCost answered: ${r.allocations} allocations across ${r.namespaces} namespaces yesterday.` } : { ok: false, text: r.error ?? "Test failed" });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  };
  const remove = async (id: string) => {
    await api(`/api/k8s/clusters/${id}`, { method: "DELETE" }).catch((e: Error) => setMsg({ ok: false, text: e.message }));
    reload();
  };
  const field = (k: keyof typeof f, label: string, placeholder = "") => (
    <label className="field"><span className="field-label">{label}</span><input value={f[k]} placeholder={placeholder} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>
  );
  return (
    <div className="page">
      <header className="page-head">
        <h1>Kubernetes settings</h1>
        <p className="muted">Each cluster runs OpenCost; Sightline only calls its read-only allocation API. No kubeconfig, service account token or cluster role is given to Sightline. Admins only.</p>
      </header>
      {msg && <div className={msg.ok ? "notice" : "notice error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
      <table className="data-table">
        <thead><tr><th scope="col">Cluster</th><th scope="col">OpenCost URL</th><th scope="col">Shared namespaces</th><th scope="col" /></tr></thead>
        <tbody>
          {clusters.map((c) => (
            <tr key={c.id}><td>{c.name}</td><td className="small">{c.url ?? "—"}</td><td className="small">{c.sharedNamespaces?.join(", ")}</td><td><button className="button" onClick={() => test(c.id)}>Test</button> <button className="button" onClick={() => remove(c.id)}>Remove</button></td></tr>
          ))}
          {!clusters.length && <tr><td colSpan={4} className="muted">No clusters yet. Follow the setup guide, then add one below.</td></tr>}
        </tbody>
      </table>
      <form className="panel form-grid" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <h2>Add a cluster</h2>
        {field("name", "Name", "prod-eks")}
        {field("url", "OpenCost API URL", "http://opencost.opencost.svc:9003")}
        {field("eksClusterName", "EKS cluster name (if different)")}
        {field("accountId", "AWS account ID")}
        {field("region", "Region", "eu-west-2")}
        {field("sharedNamespaces", "Shared namespaces (comma-separated)")}
        {field("nodeTagKey", "Node tag key in the bill")}
        <button type="submit" className="button primary">Add cluster</button>
      </form>
    </div>
  );
}
