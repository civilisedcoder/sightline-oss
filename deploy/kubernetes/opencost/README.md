# Kubernetes cost with OpenCost (read-only)

Sightline's Kubernetes module reads cost allocation from [OpenCost](https://www.opencost.io) running **inside your cluster**. Sightline:

- calls one endpoint, `GET /allocation/compute` on port 9003 (daily steps, per container, idle included);
- gets **no** kubeconfig, service account token, ClusterRole or AWS permission for this;
- never writes to the cluster or changes workloads (rightsizing is advice only).

## 1. Install OpenCost

```sh
helm repo add opencost https://opencost.github.io/opencost-helm-chart
helm upgrade --install opencost opencost/opencost -n opencost --create-namespace \
  -f values-sightline.yaml --set clusterName=<eks-cluster-name> \
  --set opencost.exporter.defaultClusterId=<eks-cluster-name>
```

OpenCost needs Prometheus (in-cluster, or Amazon Managed Service for Prometheus). `values-sightline.yaml` disables the UI, the MCP server, cloud costs and write (admin token) endpoints, keeps the service `ClusterIP`, runs as non-root with a read-only root filesystem, and keeps the chart's read-only ClusterRole (get/list/watch).

## 2. Least-privilege access

| Who | Needs | Doesn't need |
|---|---|---|
| OpenCost pod | Read-only ClusterRole from the chart; Prometheus query access | AWS credentials (unless you enable OpenCost's own cloud costs) |
| Sightline | Network reach to `opencost:9003` | Kubernetes credentials, AWS EKS permissions |
| Sightline (bill match) | The existing read-only CUR/Cost Explorer access | Anything new |

- Apply `networkpolicy.yaml` so only Sightline can reach port 9003.
- If Sightline runs outside the cluster (the in-account ECS/EC2 deployment), expose OpenCost through an **internal** NLB in private subnets with a security group that only admits Sightline's security group. Never a public load balancer: OpenCost's API has no authentication of its own.
- If you put an authenticating proxy in front, give Sightline the token as `SIGHTLINE_OPENCOST_TOKEN` (env var / Secrets Manager). Never in the URL, in git or in Sightline's settings.

## 3. Connect in Sightline

Kubernetes → Settings (admin): name, OpenCost URL (e.g. `http://opencost.opencost.svc:9003` in-cluster, or the internal NLB's DNS name), EKS cluster name, account and region, shared namespaces (default `kube-system`), and the node tag key (default `eks:cluster-name`). **Test** makes one GET for yesterday.

## 4. Bill reconciliation (optional)

EKS managed node groups tag instances with `eks:cluster-name`. Activate it as a **cost allocation tag** in the billing console; then Sightline sums EC2/EBS lines with that tag from CUR (or Cost Explorer) and compares them with OpenCost's total. The EKS control plane (`AmazonEKS`) is shown separately because OpenCost doesn't price it. OpenCost prices nodes from on-demand list prices unless you set up its CUR integration, so compare against the **amortized** metric when you use Savings Plans, RIs or Spot.

## Cost

OpenCost is free and open source; it uses about 10m CPU / 55Mi memory plus Prometheus storage. Sightline's calls are free; reconciliation runs two CUR/Cost Explorer queries (CE about $0.01 each).
