import Link from "next/link";

/** Kubernetes setup guide (standalone: works without the AWS or LLM modules). */
export default function Page() {
  return (
    <div className="page">
      <header className="page-head">
        <h1>Kubernetes setup guide</h1>
        <p className="muted">Sightline reads cost from OpenCost running inside your cluster. Sightline gets no Kubernetes credentials and never writes to the cluster. Full details: <code>deploy/kubernetes/opencost/README.md</code>.</p>
      </header>
      <ol className="setup-steps numbered-headings">
        <li>
          <h2>1. Install OpenCost with Sightline&apos;s values</h2>
          <pre><code>{`helm repo add opencost https://opencost.github.io/opencost-helm-chart
helm upgrade --install opencost opencost/opencost -n opencost --create-namespace \\
  -f deploy/kubernetes/opencost/values-sightline.yaml \\
  --set clusterName=<your-cluster>`}</code></pre>
          <p className="small muted">OpenCost&apos;s own ClusterRole is read-only (get, list, watch). The values turn off the UI, the MCP server, cloud-cost and admin endpoints, and keep the service ClusterIP.</p>
        </li>
        <li>
          <h2>2. Restrict who can reach the API</h2>
          <p>Apply <code>deploy/kubernetes/opencost/networkpolicy.yaml</code> so only Sightline (or the internal load balancer it uses) can reach port 9003. If Sightline runs outside the cluster in the same VPC, expose OpenCost on an internal NLB whose security group only admits Sightline.</p>
        </li>
        <li>
          <h2>3. Add the cluster in Sightline</h2>
          <p>In <Link href="/kubernetes/settings">Kubernetes → Settings</Link>, add the OpenCost URL and the EKS cluster name, then press <strong>Test</strong>. If you put an auth proxy in front of OpenCost, set <code>SIGHTLINE_OPENCOST_TOKEN</code> in Sightline&apos;s environment (never in the URL).</p>
        </li>
        <li>
          <h2>4. Optional: match the bill</h2>
          <p>Activate <code>eks:cluster-name</code> as a cost allocation tag (Billing → Cost allocation tags) so <Link href="/kubernetes/reconcile">Bill reconciliation</Link> can find the cluster&apos;s EC2 lines in CUR or Cost Explorer.</p>
        </li>
      </ol>
      <p className="small muted">No cluster yet? Every Kubernetes page has a <strong>Demo data</strong> switch.</p>
    </div>
  );
}
