/**
 * Read-only ECS cost checks. Deterministic; savings only from verified prices,
 * otherwise reported as unknown.
 */
import {
  ECSClient,
  ListClustersCommand,
  DescribeClustersCommand,
  ListServicesCommand,
  DescribeServicesCommand,
  type Cluster,
  type Service,
} from "@aws-sdk/client-ecs";
import { CloudWatchClient } from "@aws-sdk/client-cloudwatch";
import type { Check, Finding, ScanContext } from "../types";
import { clientOpts, IDLE_LOOKBACK_DAYS, lookbackWindow } from "../aws-client";
import { getMetricAggregates } from "../cloudwatch-batch";
import { guardedRun, isNonProd } from "./_helpers";
import { awsConfig } from "@/lib/aws/endpoint";

export const ECS_ZERO_DESIRED_LB_CHECK_ID = "ecs.zero-desired-with-load-balancer";
export const ECS_LOW_UTIL_CHECK_ID = "ecs.overprovisioned-services";
export const ECS_FARGATE_SPOT_CHECK_ID = "ecs.fargate-spot-candidates";
export const ECS_EMPTY_CLUSTER_CHECK_ID = "ecs.empty-clusters-with-instances";

export const ECS_ACTIONS = ["ecs:ListClusters", "ecs:DescribeClusters", "ecs:ListServices", "ecs:DescribeServices"] as const;
export const ECS_UTIL_ACTIONS = [...ECS_ACTIONS, "cloudwatch:GetMetricData"] as const;

/** Thresholds for "overprovisioned": peak daily-average CPU and memory over the lookback. */
export const ECS_LOW_CPU_PCT = 10;
export const ECS_LOW_MEM_PCT = 20;

const ecsTags = (tags: { key?: string; value?: string }[] | undefined) => {
  const out: Record<string, string> = {};
  for (const t of tags ?? []) if (t.key) out[t.key] = t.value ?? "";
  return out;
};

function clusterName(arn: string | undefined): string {
  return (arn ?? "").split("/").pop() ?? "";
}

function serviceBase(s: Service, region: string, accountId: string, checkId: string) {
  return {
    pillar: "cost" as const,
    resourceArn: s.serviceArn,
    resourceType: "AWS::ECS::Service",
    region,
    accountId,
    status: "open" as const,
    checkId,
    tags: ecsTags(s.tags),
  };
}

const rawService = (s: Service) => ({
  serviceName: s.serviceName,
  cluster: clusterName(s.clusterArn),
  desiredCount: s.desiredCount,
  runningCount: s.runningCount,
  launchType: s.launchType,
  capacityProviderStrategy: s.capacityProviderStrategy?.map((c) => c.capacityProvider),
  targetGroups: (s.loadBalancers ?? []).map((l) => l.targetGroupArn ?? l.loadBalancerName).filter(Boolean),
  createdAt: s.createdAt?.toISOString?.(),
});

export function findingsForZeroDesiredWithLb(services: Service[], region: string, accountId: string): Finding[] {
  return services
    .filter((s) => s.status === "ACTIVE" && s.desiredCount === 0 && (s.loadBalancers ?? []).length > 0)
    .map((s) => ({
      ...serviceBase(s, region, accountId, ECS_ZERO_DESIRED_LB_CHECK_ID),
      id: `ecs-zero-lb-${clusterName(s.clusterArn)}-${s.serviceName}`,
      title: `ECS service scaled to 0 but still attached to a load balancer: ${s.serviceName}`,
      severity: "low" as const,
      evidence: {
        summary: `Service ${s.serviceName} in cluster ${clusterName(s.clusterArn)} has desiredCount 0 but still references ${(s.loadBalancers ?? []).length} target group(s). The load balancer keeps billing hourly while the service serves nothing.`,
        raw: rawService(s),
      },
      fixGuidance: "If the service is retired, delete it and remove its target group / listener rule, then delete the load balancer if nothing else uses it.",
      costHint: {
        monthlyCost: null,
        savingPercent: 100,
        category: "idle" as const,
        confidence: 0.7,
        risk: "low" as const,
        effort: "hours" as const,
        lookbackDays: 0,
        basis: "Saving unknown here: the load balancer may serve other targets. An ALB with no registered targets is priced under the idle-ALB check instead (no double counting).",
      },
    }));
}

export function findingsForFargateSpot(services: Service[], region: string, accountId: string): Finding[] {
  return services
    .filter((s) => {
      if (s.status !== "ACTIVE" || (s.desiredCount ?? 0) === 0) return false;
      const providers = (s.capacityProviderStrategy ?? []).map((c) => c.capacityProvider);
      const onDemandFargate = s.launchType === "FARGATE" || (providers.length > 0 && providers.every((p) => p === "FARGATE"));
      return onDemandFargate && isNonProd(ecsTags(s.tags));
    })
    .map((s) => ({
      ...serviceBase(s, region, accountId, ECS_FARGATE_SPOT_CHECK_ID),
      id: `ecs-spot-${clusterName(s.clusterArn)}-${s.serviceName}`,
      title: `Non-production Fargate service could use Fargate Spot: ${s.serviceName}`,
      severity: "low" as const,
      evidence: {
        summary: `Service ${s.serviceName} runs ${s.desiredCount} on-demand Fargate task(s) and is tagged non-production. Fargate Spot runs the same tasks at a discount, with a 2-minute interruption notice.`,
        raw: rawService(s),
      },
      fixGuidance: "Switch the service's capacity provider strategy to FARGATE_SPOT (optionally with a FARGATE base of 1) if the workload tolerates interruptions.",
      costHint: {
        monthlyCost: null,
        savingPercent: 0,
        category: "architecture" as const,
        confidence: 0.6,
        risk: "medium" as const,
        effort: "minutes" as const,
        lookbackDays: 0,
        basis: "Saving unknown: Fargate and Fargate Spot prices are not in the verified price table (Spot discounts vary).",
      },
    }));
}

export function findingsForEmptyClusters(clusters: Cluster[], region: string, accountId: string): Finding[] {
  return clusters
    .filter(
      (c) =>
        c.status === "ACTIVE" &&
        (c.registeredContainerInstancesCount ?? 0) > 0 &&
        (c.runningTasksCount ?? 0) === 0 &&
        (c.pendingTasksCount ?? 0) === 0 &&
        (c.activeServicesCount ?? 0) === 0
    )
    .map((c) => ({
      id: `ecs-empty-${c.clusterName}`,
      title: `ECS cluster with EC2 instances but no tasks or services: ${c.clusterName}`,
      severity: "medium" as const,
      pillar: "cost" as const,
      resourceArn: c.clusterArn,
      resourceType: "AWS::ECS::Cluster",
      region,
      accountId,
      status: "open" as const,
      checkId: ECS_EMPTY_CLUSTER_CHECK_ID,
      tags: ecsTags(c.tags),
      evidence: {
        summary: `Cluster ${c.clusterName} has ${c.registeredContainerInstancesCount} registered EC2 container instance(s) but 0 running or pending tasks and 0 active services. The instances are billed while idle.`,
        raw: {
          clusterName: c.clusterName,
          registeredContainerInstancesCount: c.registeredContainerInstancesCount,
          runningTasksCount: c.runningTasksCount,
          pendingTasksCount: c.pendingTasksCount,
          activeServicesCount: c.activeServicesCount,
        },
      },
      fixGuidance: "Scale the cluster's Auto Scaling group / capacity provider to 0, or remove the cluster if it is retired.",
      costHint: {
        monthlyCost: null,
        savingPercent: 100,
        category: "idle" as const,
        confidence: 0.75,
        risk: "low" as const,
        effort: "minutes" as const,
        lookbackDays: 0,
        basis: "Saving unknown: EC2 instance-hour prices are not in the verified price table.",
      },
    }));
}

export function findingsForOverprovisioned(
  services: Service[],
  util: Map<string, { max?: number; count: number }>,
  region: string,
  accountId: string,
  start: Date,
  lookbackDays = IDLE_LOOKBACK_DAYS
): Finding[] {
  return services
    .filter((s) => s.status === "ACTIVE" && (s.desiredCount ?? 0) > 0 && s.createdAt && s.createdAt.getTime() <= start.getTime())
    .filter((s) => {
      const cpu = util.get(`${s.serviceArn}:cpu`);
      const mem = util.get(`${s.serviceArn}:mem`);
      return !!cpu && !!mem && cpu.count > 0 && mem.count > 0 && (cpu.max ?? 0) < ECS_LOW_CPU_PCT && (mem.max ?? 0) < ECS_LOW_MEM_PCT;
    })
    .map((s) => {
      const cpu = util.get(`${s.serviceArn}:cpu`)!;
      const mem = util.get(`${s.serviceArn}:mem`)!;
      return {
        ...serviceBase(s, region, accountId, ECS_LOW_UTIL_CHECK_ID),
        id: `ecs-lowutil-${clusterName(s.clusterArn)}-${s.serviceName}`,
        title: `Overprovisioned ECS service: ${s.serviceName}`,
        severity: "low" as const,
        evidence: {
          summary: `Service ${s.serviceName} peaked at ${(cpu.max ?? 0).toFixed(1)}% CPU and ${(mem.max ?? 0).toFixed(1)}% memory (daily averages, CloudWatch AWS/ECS) over ${lookbackDays} days, below ${ECS_LOW_CPU_PCT}% / ${ECS_LOW_MEM_PCT}%.`,
          raw: { ...rawService(s), peakCpuPct: cpu.max, peakMemPct: mem.max, lookbackDays },
        },
        fixGuidance: "Lower the task definition's CPU / memory reservation (or the task count) and watch utilisation after the change.",
        costHint: {
          monthlyCost: null,
          savingPercent: 0,
          category: "rightsize" as const,
          confidence: 0.65,
          risk: "low" as const,
          effort: "hours" as const,
          lookbackDays,
          basis: "Saving unknown: Fargate / EC2 task prices are not in the verified price table.",
        },
      };
    });
}

/* ───────────── AWS listing ───────────── */

async function listClusters(ecs: ECSClient): Promise<Cluster[]> {
  const arns: string[] = [];
  let next: string | undefined;
  do {
    const page = await ecs.send(new ListClustersCommand({ nextToken: next }));
    arns.push(...(page.clusterArns ?? []));
    next = page.nextToken;
  } while (next);
  const out: Cluster[] = [];
  for (let i = 0; i < arns.length; i += 100) {
    const page = await ecs.send(new DescribeClustersCommand({ clusters: arns.slice(i, i + 100), include: ["TAGS"] }));
    out.push(...(page.clusters ?? []));
  }
  return out;
}

async function listServices(ecs: ECSClient, clusters: Cluster[]): Promise<Service[]> {
  const out: Service[] = [];
  for (const c of clusters) {
    const arns: string[] = [];
    let next: string | undefined;
    do {
      const page = await ecs.send(new ListServicesCommand({ cluster: c.clusterArn, nextToken: next }));
      arns.push(...(page.serviceArns ?? []));
      next = page.nextToken;
    } while (next);
    for (let i = 0; i < arns.length; i += 10) {
      const page = await ecs.send(new DescribeServicesCommand({ cluster: c.clusterArn, services: arns.slice(i, i + 10), include: ["TAGS"] }));
      out.push(...(page.services ?? []));
    }
  }
  return out;
}

function serviceCheck(id: string, name: string, description: string, fn: (s: Service[], region: string, accountId: string) => Finding[]): Check {
  return {
    id,
    name,
    pillar: "cost",
    scope: "regional",
    description,
    run(ctx: ScanContext) {
      return guardedRun(this, ctx, ECS_ACTIONS, async (accountId) => {
        const ecs = new ECSClient(awsConfig(clientOpts(ctx.region, ctx.credentials)));
        return fn(await listServices(ecs, await listClusters(ecs)), ctx.region, accountId);
      });
    },
  };
}

export const ecsZeroDesiredWithLbCheck = serviceCheck(ECS_ZERO_DESIRED_LB_CHECK_ID, "ECS services at 0 with load balancers", "ECS services with desiredCount 0 that still reference target groups.", findingsForZeroDesiredWithLb);
export const ecsFargateSpotCheck = serviceCheck(ECS_FARGATE_SPOT_CHECK_ID, "Fargate Spot candidates", "On-demand Fargate services tagged non-production.", findingsForFargateSpot);

export const ecsEmptyClustersCheck: Check = {
  id: ECS_EMPTY_CLUSTER_CHECK_ID,
  name: "Empty ECS clusters with EC2 instances",
  pillar: "cost",
  scope: "regional",
  description: "ECS clusters with registered EC2 container instances but no tasks or services.",
  run(ctx) {
    return guardedRun(this, ctx, ECS_ACTIONS, async (accountId) =>
      findingsForEmptyClusters(await listClusters(new ECSClient(awsConfig(clientOpts(ctx.region, ctx.credentials)))), ctx.region, accountId)
    );
  },
};

export const ecsOverprovisionedCheck: Check = {
  id: ECS_LOW_UTIL_CHECK_ID,
  name: "Overprovisioned ECS services",
  pillar: "cost",
  scope: "regional",
  description: `Running ECS services whose peak daily CPU < ${ECS_LOW_CPU_PCT}% and memory < ${ECS_LOW_MEM_PCT}% over 14 days.`,
  run(ctx) {
    return guardedRun(this, ctx, ECS_UTIL_ACTIONS, async (accountId) => {
      const { start, end } = lookbackWindow(IDLE_LOOKBACK_DAYS);
      const ecs = new ECSClient(awsConfig(clientOpts(ctx.region, ctx.credentials)));
      const services = (await listServices(ecs, await listClusters(ecs))).filter(
        (s) => s.status === "ACTIVE" && (s.desiredCount ?? 0) > 0 && s.createdAt && s.createdAt.getTime() <= start.getTime()
      );
      if (services.length === 0) return [];
      const q = (s: Service, metricName: string, k: string) => ({
        key: `${s.serviceArn}:${k}`,
        namespace: "AWS/ECS",
        metricName,
        dimensions: [
          { Name: "ClusterName", Value: clusterName(s.clusterArn) },
          { Name: "ServiceName", Value: s.serviceName! },
        ],
        period: 86400,
        stat: "Average" as const,
      });
      const agg = await getMetricAggregates(
        new CloudWatchClient(awsConfig(clientOpts(ctx.region, ctx.credentials))),
        services.flatMap((s) => [q(s, "CPUUtilization", "cpu"), q(s, "MemoryUtilization", "mem")]),
        start,
        end
      );
      return findingsForOverprovisioned(services, agg, ctx.region, accountId, start);
    });
  },
};

export const ECS_CHECKS: Check[] = [ecsZeroDesiredWithLbCheck, ecsOverprovisionedCheck, ecsFargateSpotCheck, ecsEmptyClustersCheck];
