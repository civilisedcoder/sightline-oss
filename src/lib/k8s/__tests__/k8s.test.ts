import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseVirtualTag } from "@/lib/allocation/virtual-tags";
import { parseAllocationPolicy } from "@/lib/allocation/showback";
import { opportunitiesForModule } from "@/lib/modules/registry";
import { computeK8sCosts, labelKeys } from "../allocation";
import { parseCluster } from "../config";
import { DEMO_CLUSTER, demoBillRunner, demoK8sLines } from "../demo";
import { allocationUrl, fetchAllocations, OpenCostError, parseAllocationResponse, validateOpenCostUrl } from "../opencost";
import { reconcileCluster, reconcileQueries } from "../reconcile";
import { confidenceFor, K8S_RIGHTSIZE_CHECK_ID, rightsizingOpportunities } from "../rightsizing";
import { IDLE, NO_LABEL, SHARED } from "../types";
import { k8sAttrs, k8sShowback, k8sVirtualTagTotals } from "../vtags";

const START = "2026-10-01";
const END = "2026-10-15";
const lines = demoK8sLines(START, END);
const total = Math.round(lines.reduce((s, l) => s + l.totalCost, 0) * 1e4) / 1e4;
const opts = { groupBy: "namespace" as const, idle: "separate" as const, shared: "separate" as const, sharedNamespaces: DEMO_CLUSTER.sharedNamespaces };

const sample = {
  code: 200,
  data: [
    {
      "demo/payments/deployment/payments-api/payments-api-1/api": {
        name: "x",
        properties: { cluster: "demo", namespace: "payments", controllerKind: "deployment", controller: "payments-api", pod: "payments-api-1", container: "api", node: "n1", labels: { team: "payments" } },
        window: { start: "2026-10-01T00:00:00Z", end: "2026-10-02T00:00:00Z" },
        start: "2026-10-01T00:00:00Z",
        minutes: 1440, cpuCost: 1.5, ramCost: 0.5, totalCost: 2.1, pvCost: 0.1,
        cpuCoreRequestAverage: 2, cpuCoreUsageAverage: 0.2, ramByteRequestAverage: 4e9, ramByteUsageAverage: 1e9,
        rawAllocationOnly: { cpuCoreUsageMax: 0.4, ramByteUsageMax: 1.5e9 },
      },
      "demo/__idle__": { name: "__idle__", properties: { cluster: "demo" }, start: "2026-10-01T00:00:00Z", minutes: 1440, totalCost: 3 },
      "demo/__unallocated__": { name: "__unallocated__", properties: { cluster: "demo", namespace: "" }, start: "2026-10-01T00:00:00Z", totalCost: 0.2 },
    },
  ],
};

describe("OpenCost client (read-only)", () => {
  it("validates the base URL", () => {
    assert.equal(validateOpenCostUrl("http://opencost.opencost.svc:9003/"), "http://opencost.opencost.svc:9003");
    for (const bad of ["", "ftp://x", "http://u:p@x:9003", "http://x:9003/?a=1", "not a url"]) assert.throws(() => validateOpenCostUrl(bad), OpenCostError, bad);
  });
  it("asks for daily per-container allocations with idle, nothing shared server-side", () => {
    const u = new URL(allocationUrl("http://oc:9003", START, END));
    assert.equal(u.pathname, "/allocation/compute");
    assert.equal(u.searchParams.get("window"), "2026-10-01T00:00:00Z,2026-10-15T00:00:00Z");
    assert.equal(u.searchParams.get("step"), "1d");
    assert.equal(u.searchParams.get("includeIdle"), "true");
    assert.equal(u.searchParams.get("shareIdle"), "false");
    assert.match(u.searchParams.get("aggregate")!, /container/);
  });
  it("parses allocations, idle, unallocated and peaks", () => {
    const ls = parseAllocationResponse(sample, "fallback");
    assert.equal(ls.length, 3);
    const a = ls.find((l) => l.pod === "payments-api-1")!;
    assert.deepEqual([a.date, a.cluster, a.namespace, a.controller, a.labels.team, a.cpuCoreUsageMax, a.idle], ["2026-10-01", "demo", "payments", "payments-api", "payments", 0.4, false]);
    assert.ok(ls.find((l) => l.idle)!.totalCost === 3);
    assert.ok(ls.find((l) => l.unallocated));
    assert.throws(() => parseAllocationResponse({ code: 500, message: "boom" }, "c"), /500/);
  });
  it("fetches with GET only, optional bearer token, and maps failures", async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const ok = (async (url: string, init?: RequestInit) => (seen.push({ url, init }), new Response(JSON.stringify(sample), { status: 200 }))) as unknown as typeof fetch;
    const ls = await fetchAllocations({ url: "http://oc:9003", name: "demo" }, START, END, { fetch: ok, token: "t0k" });
    assert.equal(ls.length, 3);
    assert.equal(seen[0]!.init!.method, "GET");
    assert.equal((seen[0]!.init!.headers as Record<string, string>).Authorization, "Bearer t0k");
    const e500 = (async () => new Response("no", { status: 503 })) as unknown as typeof fetch;
    await assert.rejects(fetchAllocations({ url: "http://oc:9003", name: "d" }, START, END, { fetch: e500 }), /HTTP 503/);
    const down = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    await assert.rejects(fetchAllocations({ url: "http://oc:9003", name: "d" }, START, END, { fetch: down }), /Could not reach OpenCost/);
    const junk = (async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    await assert.rejects(fetchAllocations({ url: "http://oc:9003", name: "d" }, START, END, { fetch: junk }), /invalid JSON/);
  });
});

describe("cost per namespace, workload and label", () => {
  it("every grouping and idle/shared mode reconciles exactly", () => {
    for (const groupBy of ["namespace", "workload", "label", "cluster", "controller_kind"] as const)
      for (const idle of ["separate", "share"] as const)
        for (const shared of ["separate", "proportional"] as const) {
          const r = computeK8sCosts(lines, { ...opts, groupBy, idle, shared, labelKey: "team" });
          assert.ok(r.reconciled, `${groupBy}/${idle}/${shared}`);
          assert.ok(Math.abs(r.total - total) < 0.0001);
        }
  });
  it("idle is its own row or spread; shared namespaces spread proportionally", () => {
    const sep = computeK8sCosts(lines, opts);
    const idleRow = sep.rows.find((r) => r.group === IDLE)!;
    assert.equal(idleRow.total, 6.5 * 14);
    assert.equal(sep.idleTotal, 91);
    assert.ok(sep.idleShare > 0.1 && sep.idleShare < 0.5);
    assert.ok(sep.rows.find((r) => r.group === "kube-system"));
    const spread = computeK8sCosts(lines, { ...opts, idle: "share", shared: "proportional" });
    assert.equal(spread.rows.find((r) => r.group === IDLE), undefined);
    assert.equal(spread.rows.find((r) => r.group === "kube-system"), undefined);
    const p = spread.rows.find((r) => r.group === "payments")!;
    assert.ok(p.idle > 0 && p.shared > 0 && Math.abs(p.total - (p.direct + p.idle + p.shared)) < 0.005);
  });
  it("workload and label groupings; shared namespaces fold into (shared) for non-namespace views", () => {
    const w = computeK8sCosts(lines, { ...opts, groupBy: "workload" });
    assert.ok(w.rows.some((r) => r.group === "payments/deployment/payments-api"));
    assert.ok(w.rows.some((r) => r.group === SHARED));
    const l = computeK8sCosts(lines, { ...opts, groupBy: "label", labelKey: "team" });
    assert.ok(l.rows.some((r) => r.group === "payments") && l.rows.some((r) => r.group === NO_LABEL));
    assert.throws(() => computeK8sCosts(lines, { ...opts, groupBy: "label" }), /labelKey/);
    assert.deepEqual(labelKeys(lines).slice(0, 2).sort(), ["app", "team"]);
  });
});

describe("namespaces and labels as virtual tag and showback inputs", () => {
  const vt = parseVirtualTag(
    {
      key: "Team",
      rules: [
        { value: "payments", conditions: [{ dim: "tag", tagKey: "k8s:namespace", op: "in", values: ["payments"] }] },
        { value: "orders", conditions: [{ dim: "tag", tagKey: "k8s:label:team", op: "in", values: ["orders"] }] },
        { value: "platform", conditions: [{ dim: "tag", tagKey: "k8s:namespace", op: "in", values: ["kube-system", "monitoring", "ingress-nginx", IDLE] }] },
      ],
    },
    "t"
  );
  it("exposes Kubernetes context as tags", () => {
    const a = k8sAttrs(lines[0]!, { account: "123456789012" });
    assert.equal(a.service, "Kubernetes");
    assert.equal(a.tags["k8s:namespace"], lines[0]!.namespace);
    assert.ok(a.tags["k8s:workload"] && a.tags["k8s:label:team"]);
  });
  it("virtual tag totals cover every cent", () => {
    const t = k8sVirtualTagTotals(vt, lines);
    assert.deepEqual([...t.keys()].sort(), ["(unallocated)", "orders", "payments", "platform"]);
    assert.ok(Math.abs([...t.values()].reduce((s, v) => s + v, 0) - total) < 0.01);
  });
  it("showback over Kubernetes reconciles, with platform cost split", () => {
    const policy = parseAllocationPolicy({ name: "K8s teams", vtagId: vt.id, teams: [{ value: "payments" }, { value: "orders" }], sharedPools: [{ name: "Platform", values: ["platform"], method: "proportional" }] }, "t", [vt]);
    const r = k8sShowback(policy, vt, lines, { start: START, end: END, currency: "USD" });
    assert.ok(r.reconciled);
    assert.ok(r.lines.every((l) => l.sharedTotal > 0));
    assert.deepEqual(r.unassigned.map((u) => u.value), ["(unallocated)"]);
  });
});

describe("request vs usage rightsizing", () => {
  const opps = rightsizingOpportunities(lines, DEMO_CLUSTER, { start: START, end: END });
  it("flags over-requested workloads only, as rightsize CostOpportunity items", () => {
    const ids = opps.map((o) => o.resource.id);
    assert.ok(ids.includes("demo-eks/payments/deployment/payments-api"));
    assert.ok(ids.includes("demo-eks/orders/deployment/orders-api"));
    assert.ok(!ids.includes("demo-eks/payments/deployment/ledger-worker"), "busy workload left alone");
    assert.ok(!ids.includes("demo-eks/orders/statefulset/orders-db"));
    for (const o of opps) {
      assert.equal(o.checkId, K8S_RIGHTSIZE_CHECK_ID);
      assert.equal(o.analysis.category, "rightsize");
      assert.ok(o.economics.estimatedMonthlySaving > 0 && o.economics.estimatedMonthlySaving < o.economics.currentMonthlyCost);
      assert.ok(o.analysis.confidence >= 0.2 && o.analysis.confidence <= 0.85);
      assert.match(o.economics.basis!, /autoscaler/);
    }
    for (let i = 1; i < opps.length; i++) assert.ok(opps[i - 1]!.economics.estimatedMonthlySaving >= opps[i]!.economics.estimatedMonthlySaving);
  });
  it("payments-api saving matches the formula", () => {
    const o = opps.find((x) => x.resource.id.endsWith("payments-api"))!;
    // 3 pods × 24h × 14d; CPU request 2 → peak 0.6 × 1.3 = 0.78; RAM 4GiB → 1.6GiB × 1.3 = 2.08GiB.
    const cpuCost = 3 * 14 * Math.round(2 * 24 * 0.031611 * 1e4) / 1e4;
    const ramCost = 3 * 14 * Math.round(4 * 24 * 0.004237 * 1e4) / 1e4;
    const want = (cpuCost * (1 - 0.78 / 2) + ramCost * (1 - 2.08 / 4)) * (30.4 / 14);
    assert.ok(Math.abs(o.economics.estimatedMonthlySaving - Math.round(want * 100) / 100) < 0.02, `${o.economics.estimatedMonthlySaving} vs ${want}`);
    assert.equal(o.analysis.confidence, 0.8);
  });
  it("confidence drops with little data or no peak", () => {
    assert.ok(confidenceFor(2, true, 1) < confidenceFor(7, true, 1));
    assert.ok(confidenceFor(14, false, 1) < confidenceFor(14, true, 1));
    const short = rightsizingOpportunities(demoK8sLines(START, "2026-10-03"), DEMO_CLUSTER, { start: START, end: "2026-10-03" });
    assert.ok(short.every((o) => o.analysis.confidence <= 0.3));
    const noPeak = rightsizingOpportunities(lines.map((l) => ({ ...l, cpuCoreUsageMax: undefined, ramByteUsageMax: undefined })), DEMO_CLUSTER, { start: START, end: END });
    assert.ok(noPeak.every((o) => o.analysis.confidence <= 0.65));
  });
  it("the Kubernetes module owns these opportunities, not AWS", () => {
    assert.equal(opportunitiesForModule("kubernetes", opps).length, opps.length);
    assert.equal(opportunitiesForModule("aws", opps).length, 0);
  });
});

describe("matching cluster cost to EKS lines in the bill", () => {
  it("queries tagged node lines and the EKS control plane", () => {
    const q = reconcileQueries(DEMO_CLUSTER, START, END, "amortized");
    assert.deepEqual(q.nodes.filters, { tag: ["demo-eks"] });
    assert.equal(q.nodes.tagKey, "eks:cluster-name");
    assert.equal(q.nodes.metric, "amortized");
    assert.deepEqual(q.controlPlane.filters, { service: ["AmazonEKS"] });
  });
  it("demo bill reconciles as close, with the control plane kept separate", async () => {
    const r = await reconcileCluster(DEMO_CLUSTER, lines, START, END, demoBillRunner(lines));
    assert.equal(r.status, "close");
    assert.ok(r.ratio! > 0.9 && r.ratio! < 0.97);
    assert.equal(r.bill.controlPlane, 2.4 * 14);
    assert.ok(r.bill.byUsageType.some((u) => u.usageType.includes("BoxUsage")));
    assert.ok(r.notes.some((n) => /control plane/.test(n)));
  });
  it("says so when the bill has no tagged lines", async () => {
    const empty = async (q: Parameters<ReturnType<typeof demoBillRunner>>[0]) => ({ source: "cur" as const, query: q, currency: "USD", rows: [], groups: [], total: 0, dates: [], warnings: [] });
    const r = await reconcileCluster(DEMO_CLUSTER, lines, START, END, empty);
    assert.equal(r.status, "no-bill-data");
    assert.equal(r.ratio, null);
    assert.ok(r.notes[0]!.includes("cost allocation tag"));
  });
});

describe("cluster settings", () => {
  it("validates and defaults", () => {
    const c = parseCluster({ name: "prod-eks", url: "http://opencost.opencost.svc:9003", region: "eu-west-2" });
    assert.deepEqual([c.sharedNamespaces, c.nodeTagKey], [["kube-system"], "eks:cluster-name"]);
    assert.throws(() => parseCluster({ name: "x", url: "http://a:b@oc:9003" }), /credentials/);
    assert.throws(() => parseCluster({ name: "bad name!", url: "http://oc:9003" }));
    assert.throws(() => parseCluster({ name: "x", url: "http://oc:9003", accountId: "12" }));
    assert.throws(() => parseCluster({ name: "x", url: "http://oc:9003", sharedNamespaces: ["Bad_NS"] }));
  });
});
