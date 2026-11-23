/**
 * Read-only EKS cost checks. Control-plane fees use verified prices
 * (src/lib/billing/service-prices.ts); node costs are reported as unknown.
 */
import {
  EKSClient,
  ListClustersCommand,
  DescribeClusterCommand,
  ListNodegroupsCommand,
  DescribeNodegroupCommand,
  ListFargateProfilesCommand,
  DescribeClusterVersionsCommand,
  type Cluster,
  type Nodegroup,
} from "@aws-sdk/client-eks";
import { EC2Client, DescribeInstancesCommand } from "@aws-sdk/client-ec2";
import { CloudWatchClient } from "@aws-sdk/client-cloudwatch";
import type { Check, Finding, ScanContext } from "../types";
import { clientOpts, IDLE_LOOKBACK_DAYS, lookbackWindow } from "../aws-client";
import { getMetricAggregates } from "../cloudwatch-batch";
import { monthly, servicePrices } from "@/lib/billing/service-prices";
import { guardedRun, previousGenFamily } from "./_helpers";
import { awsConfig } from "@/lib/aws/endpoint";

export const EKS_EMPTY_CLUSTER_CHECK_ID = "eks.empty-clusters";
export const EKS_EXTENDED_SUPPORT_CHECK_ID = "eks.extended-support-versions";
export const EKS_IDLE_NODEGROUP_CHECK_ID = "eks.idle-node-groups";
export const EKS_PREV_GEN_NODEGROUP_CHECK_ID = "eks.previous-generation-node-groups";

export const EKS_ACTIONS = ["eks:ListClusters", "eks:DescribeCluster", "eks:ListNodegroups", "eks:DescribeNodegroup"] as const;
export const EKS_EMPTY_ACTIONS = [...EKS_ACTIONS, "eks:ListFargateProfiles", "ec2:DescribeInstances"] as const;
export const EKS_VERSION_ACTIONS = ["eks:ListClusters", "eks:DescribeCluster", "eks:DescribeClusterVersions"] as const;
export const EKS_IDLE_ACTIONS = [...EKS_ACTIONS, "cloudwatch:GetMetricData"] as const;

/** Node group is idle when its peak daily-average CPU stays below this over the lookback. */
export const EKS_IDLE_CPU_PCT = 5;

export interface ClusterInventory {
  cluster: Cluster;
  nodegroups: Nodegroup[];
  fargateProfiles: number;
  /** Running/pending EC2 instances tagged kubernetes.io/cluster/<name> (self-managed or managed nodes). */
  taggedInstances: number;
}

const clusterBase = (c: Cluster, region: string, accountId: string, checkId: string) => ({
  pillar: "cost" as const,
  resourceArn: c.arn,
  resourceType: "AWS::EKS::Cluster",
  region,
  accountId,
  status: "open" as const,
  checkId,
  tags: { ...(c.tags ?? {}) },
});

export function findingsForEmptyClusters(inv: ClusterInventory[], region: string, accountId: string): Finding[] {
  const p = servicePrices(region);
  return inv
    .filter(
      (i) =>
        i.cluster.status === "ACTIVE" &&
        !i.cluster.computeConfig?.enabled && // Auto Mode manages nodes itself
        i.fargateProfiles === 0 &&
        i.taggedInstances === 0 &&
        i.nodegroups.every((n) => (n.scalingConfig?.desiredSize ?? 0) === 0)
    )
    .map((i) => {
      const c = i.cluster;
      const cost = p ? monthly(p.eksClusterPerHour) : null;
      return {
        ...clusterBase(c, region, accountId, EKS_EMPTY_CLUSTER_CHECK_ID),
        id: `eks-empty-${c.name}`,
        title: `EKS cluster with no nodes: ${c.name}`,
        severity: "medium" as const,
        evidence: {
          summary: `EKS cluster ${c.name} is ACTIVE with ${i.nodegroups.length} node group(s) all at desired size 0, no Fargate profiles and no EC2 instances tagged for the cluster, so nothing can run on it. The control plane is billed hourly regardless.`,
          raw: { name: c.name, version: c.version, nodegroups: i.nodegroups.map((n) => n.nodegroupName), fargateProfiles: i.fargateProfiles, taggedInstances: i.taggedInstances, createdAt: c.createdAt?.toISOString?.() },
        },
        fixGuidance: "If the cluster is no longer used, delete it (after exporting any manifests or secrets you need). Sightline does not delete resources.",
        costHint: {
          monthlyCost: cost,
          savingPercent: 100,
          category: "idle" as const,
          confidence: 0.85,
          risk: "low" as const,
          effort: "hours" as const,
          lookbackDays: 0,
          basis: cost === null ? "Saving unknown: no verified EKS price for this region." : `EKS control plane $${p!.eksClusterPerHour}/hour × 730 hours (verified ${region} list price). Extended-support fees, if any, are under the extended-support check.`,
        },
      };
    });
}

/** versionStatus by Kubernetes version, from DescribeClusterVersions. */
export function findingsForExtendedSupport(clusters: Cluster[], versionStatus: Map<string, string>, region: string, accountId: string): Finding[] {
  const p = servicePrices(region);
  return clusters
    .filter((c) => c.status === "ACTIVE" && c.version && versionStatus.get(c.version) === "EXTENDED_SUPPORT")
    .map((c) => {
      const cost = p ? monthly(p.eksExtendedSupportExtraPerHour) : null;
      return {
        ...clusterBase(c, region, accountId, EKS_EXTENDED_SUPPORT_CHECK_ID),
        id: `eks-extended-${c.name}`,
        title: `EKS cluster on an extended-support Kubernetes version: ${c.name} (${c.version})`,
        severity: "medium" as const,
        evidence: {
          summary: `EKS cluster ${c.name} runs Kubernetes ${c.version}, which is in extended support. Extended support adds an hourly fee on top of the standard control-plane price until the cluster is upgraded.`,
          raw: { name: c.name, version: c.version, versionStatus: "EXTENDED_SUPPORT", supportType: c.upgradePolicy?.supportType },
        },
        fixGuidance: "Upgrade the cluster to a Kubernetes version in standard support (check add-on and API deprecations first).",
        costHint: {
          monthlyCost: cost,
          savingPercent: 100,
          category: "architecture" as const,
          confidence: 0.95,
          risk: "medium" as const,
          effort: "days" as const,
          lookbackDays: 0,
          basis: cost === null ? "Saving unknown: no verified EKS price for this region." : `Extended-support surcharge $${p!.eksExtendedSupportExtraPerHour}/hour × 730 hours (verified ${region} list price).`,
        },
      };
    });
}

const ngBase = (n: Nodegroup, region: string, accountId: string, checkId: string) => ({
  pillar: "cost" as const,
  resourceArn: n.nodegroupArn,
  resourceType: "AWS::EKS::Nodegroup",
  region,
  accountId,
  status: "open" as const,
  checkId,
  tags: { ...(n.tags ?? {}) },
});

export function findingsForPrevGenNodegroups(nodegroups: Nodegroup[], region: string, accountId: string): Finding[] {
  return nodegroups
    .filter((n) => n.status !== "DELETING" && (n.instanceTypes ?? []).some((t) => previousGenFamily(t)))
    .map((n) => ({
      ...ngBase(n, region, accountId, EKS_PREV_GEN_NODEGROUP_CHECK_ID),
      id: `eks-ng-prevgen-${n.clusterName}-${n.nodegroupName}`,
      title: `EKS node group on previous-generation instances: ${n.nodegroupName} (${(n.instanceTypes ?? []).join(", ")})`,
      severity: "low" as const,
      evidence: {
        summary: `Node group ${n.nodegroupName} in cluster ${n.clusterName} uses ${(n.instanceTypes ?? []).join(", ")}; previous-generation types usually cost more per unit of performance than current ones.`,
        raw: { clusterName: n.clusterName, nodegroupName: n.nodegroupName, instanceTypes: n.instanceTypes, desiredSize: n.scalingConfig?.desiredSize },
      },
      fixGuidance: "Create a replacement node group on a current-generation type (e.g. m7g/m7i/t3), drain the old one, then delete it.",
      costHint: {
        monthlyCost: null,
        savingPercent: 0,
        category: "rightsize" as const,
        confidence: 0.6,
        risk: "low" as const,
        effort: "hours" as const,
        lookbackDays: 0,
        basis: "Saving unknown: EC2 instance-hour prices are not in the verified price table.",
      },
    }));
}

export function findingsForIdleNodegroups(
  nodegroups: Nodegroup[],
  cpu: Map<string, { max?: number; count: number }>,
  region: string,
  accountId: string,
  start: Date,
  lookbackDays = IDLE_LOOKBACK_DAYS
): Finding[] {
  return nodegroups
    .filter((n) => n.status === "ACTIVE" && (n.scalingConfig?.desiredSize ?? 0) > 0 && n.createdAt && n.createdAt.getTime() <= start.getTime())
    .filter((n) => {
      const asgs = (n.resources?.autoScalingGroups ?? []).map((a) => a.name!).filter(Boolean);
      if (asgs.length === 0) return false;
      return asgs.every((a) => {
        const m = cpu.get(a);
        return !!m && m.count > 0 && (m.max ?? 0) < EKS_IDLE_CPU_PCT;
      });
    })
    .map((n) => {
      const asgs = (n.resources?.autoScalingGroups ?? []).map((a) => a.name!);
      const peak = Math.max(...asgs.map((a) => cpu.get(a)?.max ?? 0));
      return {
        ...ngBase(n, region, accountId, EKS_IDLE_NODEGROUP_CHECK_ID),
        id: `eks-ng-idle-${n.clusterName}-${n.nodegroupName}`,
        title: `Idle EKS node group (peak CPU ${peak.toFixed(1)}%): ${n.nodegroupName}`,
        severity: "medium" as const,
        evidence: {
          summary: `Node group ${n.nodegroupName} (${n.scalingConfig?.desiredSize} × ${(n.instanceTypes ?? []).join(", ")}) peaked at ${peak.toFixed(1)}% CPU (daily average, CloudWatch AWS/EC2 by Auto Scaling group) over ${lookbackDays} days, below ${EKS_IDLE_CPU_PCT}%.`,
          raw: { clusterName: n.clusterName, nodegroupName: n.nodegroupName, autoScalingGroups: asgs, peakCpuPct: peak, lookbackDays },
        },
        fixGuidance: "Lower the node group's desired/min size, consolidate workloads, or use Karpenter / cluster autoscaler to scale down idle nodes.",
        costHint: {
          monthlyCost: null,
          savingPercent: 0,
          category: "rightsize" as const,
          confidence: 0.65,
          risk: "medium" as const,
          effort: "hours" as const,
          lookbackDays,
          basis: "Saving unknown: EC2 instance-hour prices are not in the verified price table.",
        },
      };
    });
}

/* ───────────── AWS listing ───────────── */

async function listClusters(eks: EKSClient): Promise<Cluster[]> {
  const names: string[] = [];
  let next: string | undefined;
  do {
    const page = await eks.send(new ListClustersCommand({ nextToken: next }));
    names.push(...(page.clusters ?? []));
    next = page.nextToken;
  } while (next);
  const out: Cluster[] = [];
  for (const name of names) {
    const c = (await eks.send(new DescribeClusterCommand({ name }))).cluster;
    if (c) out.push(c);
  }
  return out;
}

async function listNodegroups(eks: EKSClient, clusterName: string): Promise<Nodegroup[]> {
  const names: string[] = [];
  let next: string | undefined;
  do {
    const page = await eks.send(new ListNodegroupsCommand({ clusterName, nextToken: next }));
    names.push(...(page.nodegroups ?? []));
    next = page.nextToken;
  } while (next);
  const out: Nodegroup[] = [];
  for (const nodegroupName of names) {
    const n = (await eks.send(new DescribeNodegroupCommand({ clusterName, nodegroupName }))).nodegroup;
    if (n) out.push(n);
  }
  return out;
}

async function allNodegroups(ctx: ScanContext): Promise<Nodegroup[]> {
  const eks = new EKSClient(awsConfig(clientOpts(ctx.region, ctx.credentials)));
  const clusters = await listClusters(eks);
  return (await Promise.all(clusters.map((c) => listNodegroups(eks, c.name!)))).flat();
}

export const eksEmptyClustersCheck: Check = {
  id: EKS_EMPTY_CLUSTER_CHECK_ID,
  name: "EKS clusters with no nodes",
  pillar: "cost",
  scope: "regional",
  description: "Active EKS clusters with no running nodes or Fargate profiles (control plane still billed).",
  run(ctx) {
    return guardedRun(this, ctx, EKS_EMPTY_ACTIONS, async (accountId) => {
      const eks = new EKSClient(awsConfig(clientOpts(ctx.region, ctx.credentials)));
      const ec2 = new EC2Client(awsConfig(clientOpts(ctx.region, ctx.credentials)));
      const inv: ClusterInventory[] = [];
      for (const cluster of await listClusters(eks)) {
        if (cluster.status !== "ACTIVE") continue;
        const fp = await eks.send(new ListFargateProfilesCommand({ clusterName: cluster.name, maxResults: 1 }));
        const inst = await ec2.send(
          new DescribeInstancesCommand({
            Filters: [
              { Name: "tag-key", Values: [`kubernetes.io/cluster/${cluster.name}`] },
              { Name: "instance-state-name", Values: ["pending", "running"] },
            ],
            MaxResults: 5,
          })
        );
        inv.push({
          cluster,
          nodegroups: await listNodegroups(eks, cluster.name!),
          fargateProfiles: (fp.fargateProfileNames ?? []).length,
          taggedInstances: (inst.Reservations ?? []).reduce((s, r) => s + (r.Instances ?? []).length, 0),
        });
      }
      return findingsForEmptyClusters(inv, ctx.region, accountId);
    });
  },
};

export const eksExtendedSupportCheck: Check = {
  id: EKS_EXTENDED_SUPPORT_CHECK_ID,
  name: "EKS extended-support versions",
  pillar: "cost",
  scope: "regional",
  description: "EKS clusters on Kubernetes versions in extended support (extra hourly fee).",
  run(ctx) {
    return guardedRun(this, ctx, EKS_VERSION_ACTIONS, async (accountId) => {
      const eks = new EKSClient(awsConfig(clientOpts(ctx.region, ctx.credentials)));
      const clusters = await listClusters(eks);
      if (clusters.length === 0) return [];
      const status = new Map<string, string>();
      let next: string | undefined;
      do {
        const page = await eks.send(new DescribeClusterVersionsCommand({ includeAll: true, nextToken: next }));
        for (const v of page.clusterVersions ?? []) if (v.clusterVersion && v.versionStatus) status.set(v.clusterVersion, v.versionStatus);
        next = page.nextToken;
      } while (next);
      return findingsForExtendedSupport(clusters, status, ctx.region, accountId);
    });
  },
};

export const eksPrevGenNodegroupsCheck: Check = {
  id: EKS_PREV_GEN_NODEGROUP_CHECK_ID,
  name: "EKS node groups on previous-gen instances",
  pillar: "cost",
  scope: "regional",
  description: "Managed node groups using previous-generation EC2 instance types.",
  run(ctx) {
    return guardedRun(this, ctx, EKS_ACTIONS, async (accountId) => findingsForPrevGenNodegroups(await allNodegroups(ctx), ctx.region, accountId));
  },
};

export const eksIdleNodegroupsCheck: Check = {
  id: EKS_IDLE_NODEGROUP_CHECK_ID,
  name: "Idle EKS node groups",
  pillar: "cost",
  scope: "regional",
  description: `Managed node groups whose peak daily CPU stays below ${EKS_IDLE_CPU_PCT}% over 14 days.`,
  run(ctx) {
    return guardedRun(this, ctx, EKS_IDLE_ACTIONS, async (accountId) => {
      const { start, end } = lookbackWindow(IDLE_LOOKBACK_DAYS);
      const ngs = (await allNodegroups(ctx)).filter(
        (n) => n.status === "ACTIVE" && (n.scalingConfig?.desiredSize ?? 0) > 0 && n.createdAt && n.createdAt.getTime() <= start.getTime()
      );
      const asgs = [...new Set(ngs.flatMap((n) => (n.resources?.autoScalingGroups ?? []).map((a) => a.name!).filter(Boolean)))];
      if (asgs.length === 0) return [];
      const agg = await getMetricAggregates(
        new CloudWatchClient(awsConfig(clientOpts(ctx.region, ctx.credentials))),
        asgs.map((a) => ({
          key: a,
          namespace: "AWS/EC2",
          metricName: "CPUUtilization",
          dimensions: [{ Name: "AutoScalingGroupName", Value: a }],
          period: 86400,
          stat: "Average" as const,
        })),
        start,
        end
      );
      return findingsForIdleNodegroups(ngs, agg, ctx.region, accountId, start);
    });
  },
};

export const EKS_CHECKS: Check[] = [eksEmptyClustersCheck, eksExtendedSupportCheck, eksIdleNodegroupsCheck, eksPrevGenNodegroupsCheck];
