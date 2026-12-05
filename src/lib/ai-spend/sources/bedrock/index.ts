/**
 * Bedrock AI spend source (read-only).
 *
 * Collectors only — no analysis here:
 * - Cost Explorer: billed Bedrock spend (SERVICE "Amazon Bedrock" + marketplace
 *   "(Amazon Bedrock Edition)" model lines) daily by USAGE_TYPE × REGION, by each
 *   attribution tag, and by LINKED_ACCOUNT in org scope. Called once per scan.
 * - CloudWatch AWS/Bedrock: Invocations / InputTokenCount / OutputTokenCount per
 *   ModelId per region per account, via the batched GetMetricData helper.
 * - Bedrock control plane: ListFoundationModels (model names) and
 *   ListInferenceProfiles + ListTagsForResource (application profile tags → attribution).
 *
 * Never calls InvokeModel. Access denied → info finding; the scan never fails.
 */
import { CostExplorerClient, GetCostAndUsageCommand, GetDimensionValuesCommand, type GroupDefinition } from "@aws-sdk/client-cost-explorer";
import { CloudWatchClient, ListMetricsCommand } from "@aws-sdk/client-cloudwatch";
import {
  BedrockClient,
  ListFoundationModelsCommand,
  ListInferenceProfilesCommand,
  ListTagsForResourceCommand,
} from "@aws-sdk/client-bedrock";
import { clientOpts, isAccessDenied, permissionFailureFinding } from "@/lib/scan-engine/aws-client";
import { getMetricSums, type MetricSumQuery } from "@/lib/scan-engine/cloudwatch-batch";
import type { AwsCredentialProvider, Finding } from "@/lib/scan-engine/types";
import { bedrockPrices } from "../../pricing";
import { modelFromUsageType, withEstimate } from "../../summarise";
import type {
  AiAttribution,
  AiSpendCollectContext,
  AiSpendCollection,
  AiSpendRecord,
  AiSpendSource,
  AiSpendTarget,
  AttributionKey,
} from "../../types";
import { awsConfig } from "@/lib/aws/endpoint";
import {
  defaultS3Client,
  enrichFromInvocationLogs,
  invocationLogsConfig,
  type InvocationLogsConfig,
} from "./invocation-logs/collect";
import { foundationModelId, bareModelId } from "./invocation-logs/parse";

export const BEDROCK_SOURCE_ID = "bedrock";
export const AI_SPEND_COLLECT_CHECK_ID = "ai-spend.bedrock";

export const BEDROCK_AI_SPEND_ACTIONS = [
  "ce:GetCostAndUsage",
  "ce:GetDimensionValues",
  "cloudwatch:GetMetricData",
  "cloudwatch:ListMetrics",
  "bedrock:ListFoundationModels",
  "bedrock:ListInferenceProfiles",
  "bedrock:GetInferenceProfile",
  "bedrock:ListTagsForResource",
] as const;

type Sender = { send: (cmd: any) => Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface BedrockClients {
  ce: (credentials?: AwsCredentialProvider) => Sender;
  cw: (region: string, credentials?: AwsCredentialProvider) => Sender;
  bedrock: (region: string, credentials?: AwsCredentialProvider) => Sender;
  /** Invocation-log enrichment only (S3 reads of the log bucket). */
  s3?: (region: string, credentials?: AwsCredentialProvider) => Sender;
}

export const defaultBedrockClients: BedrockClients = {
  ce: (c) => new CostExplorerClient(awsConfig(clientOpts("us-east-1", c))),
  cw: (r, c) => new CloudWatchClient(awsConfig(clientOpts(r, c))),
  bedrock: (r, c) => new BedrockClient(awsConfig(clientOpts(r, c))),
  s3: defaultS3Client,
};

const ATTR_KEYS: AttributionKey[] = ["app", "team", "customer", "developer"];
const BEDROCK_SERVICE = "Amazon Bedrock";

function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function lookbackRange(days: number, now = new Date()): { start: string; end: string; startDate: Date; endDate: Date } {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const start = new Date(end.getTime() - days * 86400000);
  return { start: fmtDate(start), end: fmtDate(end), startDate: start, endDate: end };
}

function amount(raw?: string): number {
  const n = Number.parseFloat(raw ?? "");
  return Number.isFinite(n) ? n : 0;
}

/** Map a tag key/value to an attribution slot (app/team/customer/developer or the raw key). */
export function attributionFromTags(tags: Record<string, string>, keys: string[]): AiAttribution {
  const out: Record<string, string> = {};
  for (const k of keys) {
    const v = tags[k] ?? tags[k.toLowerCase()];
    if (!v) continue;
    const slot = (ATTR_KEYS as string[]).includes(k.toLowerCase()) ? (k.toLowerCase() as AttributionKey) : k;
    out[slot] = v;
  }
  return Object.keys(out).length ? out : "unattributed";
}

function deniedFinding(region: string, accountId: string, err: unknown, actions: string[], what: string): Finding {
  return {
    ...permissionFailureFinding({
      checkId: AI_SPEND_COLLECT_CHECK_ID,
      name: `AI Spend (Bedrock) — ${what}`,
      pillar: "cost",
      region,
      accountId,
      err,
      requiredActions: actions,
    }),
    id: `perm-${AI_SPEND_COLLECT_CHECK_ID}-${what.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${accountId}-${region}`,
  };
}

function errorFinding(region: string, accountId: string, err: unknown, what: string): Finding {
  return {
    id: `err-${AI_SPEND_COLLECT_CHECK_ID}-${what.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${accountId}-${region}`,
    title: `AI Spend (Bedrock): ${what} could not be collected`,
    severity: "info",
    pillar: "cost",
    region,
    accountId,
    evidence: `${what} failed: ${err instanceof Error ? err.message : String(err)}`,
    fixGuidance: "Re-run the scan. AI spend for this source is partial; other results are unaffected.",
    status: "open",
    checkId: AI_SPEND_COLLECT_CHECK_ID,
  };
}

// ── Cost Explorer ───────────────────────────────────────────────────────────

async function ceAll(ce: Sender, input: Record<string, unknown>) {
  const out: { period: string; keys: string[]; amount: number }[] = [];
  let token: string | undefined;
  let pages = 0;
  do {
    const res = await ce.send(new GetCostAndUsageCommand({ ...(input as object), NextPageToken: token } as never));
    for (const rbt of res.ResultsByTime ?? []) {
      const period = rbt.TimePeriod?.Start ?? "";
      for (const g of rbt.Groups ?? []) {
        out.push({ period, keys: g.Keys ?? [], amount: amount(g.Metrics?.UnblendedCost?.Amount) });
      }
    }
    token = res.NextPageToken;
    pages += 1;
  } while (token && pages < 50);
  return out;
}

export async function collectBedrockCostExplorer(
  ctx: AiSpendCollectContext,
  clients: BedrockClients,
  knownModelNames: string[],
  payerAccountId: string
): Promise<{ records: AiSpendRecord[]; findings: Finding[]; status: "ok" | "partial" | "denied"; detail?: string; services: string[] }> {
  const ce = clients.ce(ctx.billingCredentials ?? ctx.targets[0]?.credentials);
  const { start, end } = lookbackRange(ctx.lookbackDays, ctx.now);
  const findings: Finding[] = [];
  const records: AiSpendRecord[] = [];
  let services = [BEDROCK_SERVICE];
  try {
    const dv = await ce.send(
      new GetDimensionValuesCommand({ TimePeriod: { Start: start, End: end }, Dimension: "SERVICE", SearchString: "Bedrock" })
    );
    const found = (dv.DimensionValues ?? [])
      .map((d: { Value?: string }) => d.Value ?? "")
      .filter((v: string) => v === BEDROCK_SERVICE || /amazon bedrock edition/i.test(v));
    services = [...new Set([BEDROCK_SERVICE, ...found])];
  } catch (err) {
    // Not fatal: fall back to the first-party service line only.
    if (!isAccessDenied(err)) findings.push(errorFinding("global", payerAccountId, err, "Cost Explorer service lookup"));
    else findings.push(deniedFinding("global", payerAccountId, err, ["ce:GetDimensionValues"], "Marketplace model lines"));
  }
  const filter = { Dimensions: { Key: "SERVICE", Values: services } };
  const base = { TimePeriod: { Start: start, End: end }, Granularity: "DAILY", Metrics: ["UnblendedCost"], Filter: filter };
  try {
    const rows = await ceAll(ce, { ...base, GroupBy: [{ Type: "DIMENSION", Key: "USAGE_TYPE" }, { Type: "DIMENSION", Key: "REGION" }] });
    for (const r of rows) {
      if (r.amount === 0) continue;
      const usageType = r.keys[0] ?? "unknown";
      const model = modelFromUsageType(usageType, knownModelNames) ?? "unidentified";
      records.push(
        withEstimate({
          source: "bedrock-cost-explorer",
          view: "usage",
          provider: "aws-bedrock",
          model,
          region: r.keys[1] || "global",
          accountId: payerAccountId,
          period: r.period,
          cost: r.amount,
          currency: ctx.currency,
          usageType,
          attribution: "unattributed",
        })
      );
    }
  } catch (err) {
    if (isAccessDenied(err)) {
      return { records, findings: [...findings, deniedFinding("global", payerAccountId, err, ["ce:GetCostAndUsage"], "Billed spend")], status: "denied", services };
    }
    return { records, findings: [...findings, errorFinding("global", payerAccountId, err, "Billed Bedrock spend")], status: "partial", services };
  }
  const extra: { view: "attribution" | "account"; dim: string; group: GroupDefinition }[] = [
    ...ctx.attributionTags.map((k) => ({ view: "attribution" as const, dim: k, group: { Type: "TAG", Key: k } as GroupDefinition })),
    ...(ctx.scope === "organization"
      ? [{ view: "account" as const, dim: "LINKED_ACCOUNT", group: { Type: "DIMENSION", Key: "LINKED_ACCOUNT" } as GroupDefinition }]
      : []),
  ];
  let partial = false;
  for (const e of extra) {
    try {
      const rows = await ceAll(ce, { ...base, GroupBy: [e.group] });
      for (const r of rows) {
        if (r.amount === 0) continue;
        const raw = r.keys[0] ?? "";
        if (e.view === "account") {
          records.push(
            withEstimate({
              source: "bedrock-cost-explorer",
              view: "account",
              provider: "aws-bedrock",
              model: "all",
              region: "global",
              accountId: raw || "unknown",
              period: r.period,
              cost: r.amount,
              currency: ctx.currency,
              attribution: "unattributed",
            })
          );
        } else {
          // CE TAG keys come back as "team$platform" ("team$" = untagged).
          const value = raw.includes("$") ? raw.slice(raw.indexOf("$") + 1) : raw;
          records.push(
            withEstimate({
              source: "bedrock-cost-explorer",
              view: "attribution",
              provider: "aws-bedrock",
              model: "all",
              region: "global",
              accountId: payerAccountId,
              period: r.period,
              cost: r.amount,
              currency: ctx.currency,
              attributionDimension: e.dim,
              attribution: value ? { [e.dim]: value } : "unattributed",
            })
          );
        }
      }
    } catch (err) {
      partial = true;
      findings.push(
        isAccessDenied(err)
          ? deniedFinding("global", payerAccountId, err, ["ce:GetCostAndUsage"], `Attribution by ${e.dim}`)
          : errorFinding("global", payerAccountId, err, `Attribution by ${e.dim}`)
      );
    }
  }
  return { records, findings, status: partial || findings.length ? "partial" : "ok", services };
}

// ── Bedrock control plane ───────────────────────────────────────────────────

export interface ProfileInfo {
  id: string;
  arn: string;
  name?: string;
  modelName?: string;
  attribution: AiAttribution;
}

export async function collectBedrockCatalog(
  target: AiSpendTarget,
  region: string,
  clients: BedrockClients,
  attributionTags: string[]
): Promise<{ modelNames: Map<string, string>; profiles: ProfileInfo[]; findings: Finding[] }> {
  const br = clients.bedrock(region, target.credentials);
  const modelNames = new Map<string, string>();
  const profiles: ProfileInfo[] = [];
  const findings: Finding[] = [];
  try {
    const res = await br.send(new ListFoundationModelsCommand({}));
    for (const m of res.modelSummaries ?? []) {
      if (m.modelId && m.modelName) modelNames.set(m.modelId, m.modelName);
      if (m.modelArn && m.modelName) modelNames.set(m.modelArn, m.modelName);
    }
  } catch (err) {
    findings.push(
      isAccessDenied(err)
        ? deniedFinding(region, target.accountId, err, ["bedrock:ListFoundationModels"], "Model catalog")
        : errorFinding(region, target.accountId, err, "Model catalog")
    );
  }
  try {
    let token: string | undefined;
    let pages = 0;
    do {
      const res = await br.send(new ListInferenceProfilesCommand({ typeEquals: "APPLICATION", nextToken: token }));
      for (const p of res.inferenceProfileSummaries ?? []) {
        if (!p.inferenceProfileArn) continue;
        const firstModel = p.models?.[0]?.modelArn ?? "";
        const fmId = firstModel.slice(firstModel.lastIndexOf("/") + 1);
        let attribution: AiAttribution = "unattributed";
        if (attributionTags.length) {
          try {
            const t = await br.send(new ListTagsForResourceCommand({ resourceARN: p.inferenceProfileArn }));
            const tags: Record<string, string> = {};
            for (const tag of t.tags ?? []) if (tag.key && tag.value) tags[tag.key] = tag.value;
            attribution = attributionFromTags(tags, attributionTags);
          } catch (err) {
            if (isAccessDenied(err)) {
              findings.push(deniedFinding(region, target.accountId, err, ["bedrock:ListTagsForResource"], "Inference profile tags"));
            }
          }
        }
        profiles.push({
          id: p.inferenceProfileId ?? p.inferenceProfileArn,
          arn: p.inferenceProfileArn,
          name: p.inferenceProfileName,
          modelName: modelNames.get(firstModel) ?? modelNames.get(fmId),
          attribution,
        });
      }
      token = res.nextToken;
      pages += 1;
    } while (token && pages < 20);
  } catch (err) {
    findings.push(
      isAccessDenied(err)
        ? deniedFinding(region, target.accountId, err, ["bedrock:ListInferenceProfiles"], "Inference profiles")
        : errorFinding(region, target.accountId, err, "Inference profiles")
    );
  }
  return { modelNames, profiles, findings };
}

// ── CloudWatch ──────────────────────────────────────────────────────────────

const METRICS = ["Invocations", "InputTokenCount", "OutputTokenCount"] as const;

export async function collectBedrockMetrics(
  target: AiSpendTarget,
  region: string,
  ctx: AiSpendCollectContext,
  clients: BedrockClients,
  catalog: { modelNames: Map<string, string>; profiles: ProfileInfo[] }
): Promise<{ records: AiSpendRecord[]; findings: Finding[] }> {
  const cw = clients.cw(region, target.credentials);
  const { start, end, startDate, endDate } = lookbackRange(ctx.lookbackDays, ctx.now);
  const modelIds = new Set<string>();
  try {
    let token: string | undefined;
    let pages = 0;
    do {
      const res = await cw.send(new ListMetricsCommand({ Namespace: "AWS/Bedrock", MetricName: "Invocations", NextToken: token }));
      for (const m of res.Metrics ?? []) {
        const dims = m.Dimensions ?? [];
        if (dims.length !== 1) continue; // only the per-ModelId series
        const d = dims[0];
        if (d?.Name === "ModelId" && d.Value) modelIds.add(d.Value);
      }
      token = res.NextToken;
      pages += 1;
    } while (token && pages < 20);
  } catch (err) {
    return {
      records: [],
      findings: [
        isAccessDenied(err)
          ? deniedFinding(region, target.accountId, err, ["cloudwatch:ListMetrics"], "Token metrics")
          : errorFinding(region, target.accountId, err, "Token metrics"),
      ],
    };
  }
  if (!modelIds.size) return { records: [], findings: [] };
  const ids = [...modelIds].sort();
  const queries: MetricSumQuery[] = ids.flatMap((id, i) =>
    METRICS.map((metric) => ({
      key: `${i}:${metric}`,
      namespace: "AWS/Bedrock",
      metricName: metric,
      dimensions: [{ Name: "ModelId", Value: id }],
      period: 86400,
    }))
  );
  let sums: Map<string, number>;
  try {
    sums = await getMetricSums(cw as never, queries, startDate, endDate);
  } catch (err) {
    return {
      records: [],
      findings: [
        isAccessDenied(err)
          ? deniedFinding(region, target.accountId, err, ["cloudwatch:GetMetricData"], "Token metrics")
          : errorFinding(region, target.accountId, err, "Token metrics"),
      ],
    };
  }
  const records: AiSpendRecord[] = ids.map((id, i) => {
    const profile = catalog.profiles.find((p) => p.arn === id || p.id === id);
    const bare = id.replace(/^(us|eu|apac|global|jp|au|ca)\./, ""); // system cross-region profile prefix
    const model =
      profile?.modelName ?? catalog.modelNames.get(id) ?? catalog.modelNames.get(bare) ?? matchPriceName(id) ?? id;
    return withEstimate({
      source: "bedrock-cloudwatch",
      view: "usage",
      provider: "aws-bedrock",
      model,
      modelId: id,
      region,
      accountId: target.accountId,
      period: `${start}/${end}`,
      invocations: sums.get(`${i}:Invocations`) ?? 0,
      inputTokens: sums.get(`${i}:InputTokenCount`) ?? 0,
      outputTokens: sums.get(`${i}:OutputTokenCount`) ?? 0,
      currency: "USD",
      attribution: profile?.attribution ?? "unattributed",
    });
  });
  return { records, findings: [] };
}

function matchPriceName(id: string): string | undefined {
  return modelFromUsageType(id, bedrockPrices().models.map((m) => m.model));
}

// ── Source ─────────────────────────────────────────────────────────────────

export function createBedrockSource(
  clients: BedrockClients = defaultBedrockClients,
  logsConfig: () => InvocationLogsConfig = invocationLogsConfig
): AiSpendSource {
  return {
    id: BEDROCK_SOURCE_ID,
    provider: "aws-bedrock",
    requiredPermissions: [...BEDROCK_AI_SPEND_ACTIONS],
    async collect(ctx: AiSpendCollectContext): Promise<AiSpendCollection> {
      const records: AiSpendRecord[] = [];
      const findings: Finding[] = [];
      const modelNames = new Map<string, string>();
      const profiles: ProfileInfo[] = [];
      let cwStatus: "ok" | "partial" | "denied" = "ok";
      for (const target of ctx.targets) {
        for (const region of target.regions) {
          const catalog = await collectBedrockCatalog(target, region, clients, ctx.attributionTags);
          for (const [k, v] of catalog.modelNames) modelNames.set(k, v);
          profiles.push(...catalog.profiles);
          findings.push(...catalog.findings);
          const metrics = await collectBedrockMetrics(target, region, ctx, clients, catalog);
          records.push(...metrics.records);
          if (metrics.findings.length) cwStatus = metrics.findings.some((f) => f.id.startsWith("perm-")) ? "denied" : "partial";
          findings.push(...metrics.findings);
        }
      }
      const known = [...new Set([...modelNames.values(), ...bedrockPrices().models.map((m) => m.model)])];
      const payer = ctx.scope === "organization" ? "organization" : ctx.targets[0]?.accountId ?? "unknown";
      const ce = await collectBedrockCostExplorer(ctx, clients, known, payer);
      records.push(...ce.records);
      findings.push(...ce.findings);
      const sources: AiSpendCollection["sources"] = [
        { kind: "bedrock-cost-explorer", status: ce.status, ...(ce.detail ? { detail: ce.detail } : {}) },
        { kind: "bedrock-cloudwatch", status: cwStatus },
      ];
      const cfg = logsConfig();
      let invocationLogs: AiSpendCollection["invocationLogs"];
      if (cfg.mode !== "off" && ce.status !== "denied") {
        const { start, end } = lookbackRange(ctx.lookbackDays, ctx.now);
        const enriched = await enrichFromInvocationLogs(
          {
            ctx,
            config: cfg,
            window: { start, end },
            services: ce.services,
            payerAccountId: payer,
            resolveLogModel: (id) => {
              const profile = profiles.find((p) => p.arn === id || p.id === id || p.id === bareModelId(id));
              return (
                profile?.modelName ??
                modelNames.get(id) ??
                modelNames.get(bareModelId(id)) ??
                modelNames.get(foundationModelId(id)) ??
                matchPriceName(foundationModelId(id))
              );
            },
            resolveUsageTypeModel: (ut) => modelFromUsageType(ut, known),
          },
          { s3: clients.s3 ?? defaultS3Client, bedrock: clients.bedrock, ce: clients.ce, cw: clients.cw }
        );
        records.push(...enriched.records);
        findings.push(...enriched.findings);
        sources.push({ kind: "bedrock-invocation-logs", status: enriched.status, ...(enriched.detail ? { detail: enriched.detail } : {}) });
        invocationLogs = enriched.summary;
      }
      return { records, findings, modelNames, sources, ...(invocationLogs ? { invocationLogs } : {}) };
    },
  };
}
