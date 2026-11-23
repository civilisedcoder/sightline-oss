/**
 * Bedrock invocation-log enrichment: AWS reads (read-only, opt-in).
 *
 * Off unless SIGHTLINE_BEDROCK_INVOCATION_LOGS is set:
 *   auto                                  discover the S3 destination per account × Region
 *                                         (bedrock:GetModelInvocationLoggingConfiguration)
 *   us-east-1=s3://bucket/prefix,...      explicit destinations (same Region for every target)
 *
 * Reads: s3:ListBucket on the log bucket and s3:GetObject on
 * {prefix}/AWSLogs/{account}/BedrockModelInvocationLogs/* only (large-body
 * objects under a data/ prefix are never listed for reading), Cost Explorer
 * (one GetCostAndUsage grouped by SERVICE × USAGE_TYPE) and CloudWatch
 * AWS/Bedrock token metrics for coverage. Never writes, never invokes a model.
 * Prompt and completion bodies are discarded while parsing.
 */
import { gunzipSync } from "node:zlib";
import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { GetModelInvocationLoggingConfigurationCommand } from "@aws-sdk/client-bedrock";
import { GetCostAndUsageCommand } from "@aws-sdk/client-cost-explorer";
import { GetMetricDataCommand, type MetricDataQuery } from "@aws-sdk/client-cloudwatch";
import { clientOpts, isAccessDenied, permissionFailureFinding } from "@/lib/scan-engine/aws-client";
import type { AwsCredentialProvider, Finding } from "@/lib/scan-engine/types";
import { awsConfig } from "@/lib/aws/endpoint";
import type { AiSpendCollectContext, AiSpendRecord, AiSpendTarget } from "../../../types";
import { allocateInvocationCosts, chooseMetadataKeys, type BilledRow, type InvocationLogStats } from "./allocate";
import { SliceAggregator, TOKEN_KINDS, type ParseStats, type TokenKind, type UsageSlice } from "./parse";

export const INVOCATION_LOGS_CHECK_ID = "ai-spend.bedrock-invocation-logs";

/** Extra read-only actions for invocation-log enrichment (S3 scoped to the log bucket in the templates). */
export const BEDROCK_INVOCATION_LOG_ACTIONS = [
  "bedrock:GetModelInvocationLoggingConfiguration",
  "s3:ListBucket",
  "s3:GetObject",
] as const;

type Sender = { send: (cmd: any) => Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface InvocationLogClients {
  s3: (region: string, credentials?: AwsCredentialProvider) => Sender;
  bedrock: (region: string, credentials?: AwsCredentialProvider) => Sender;
  ce: (credentials?: AwsCredentialProvider) => Sender;
  cw: (region: string, credentials?: AwsCredentialProvider) => Sender;
}

export const defaultS3Client = (r: string, c?: AwsCredentialProvider): Sender => new S3Client(awsConfig(clientOpts(r, c)));

export interface LogDestination {
  region: string;
  bucket: string;
  /** Key prefix without a trailing slash ("" for none). */
  prefix: string;
}

export interface InvocationLogsConfig {
  mode: "off" | "auto" | "explicit";
  destinations: LogDestination[];
  metadataKeys: string[];
  maxObjects: number;
  /** Per-object cap, compressed and decompressed. */
  maxObjectBytes: number;
}

const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const META_KEY = /^[A-Za-z0-9:_@$#=/+,\-. ]{1,256}$/;

export function invocationLogsConfig(env: NodeJS.ProcessEnv = process.env): InvocationLogsConfig & { errors: string[] } {
  const raw = (env.SIGHTLINE_BEDROCK_INVOCATION_LOGS ?? "").trim();
  const errors: string[] = [];
  const keys = (env.SIGHTLINE_BEDROCK_LOG_METADATA_KEYS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && META_KEY.test(s))
    .slice(0, 5);
  const n = (v: string | undefined, d: number, lo: number, hi: number) => {
    const x = Number.parseInt(v ?? "", 10);
    return Number.isFinite(x) ? Math.min(Math.max(x, lo), hi) : d;
  };
  const base = {
    metadataKeys: keys,
    maxObjects: n(env.SIGHTLINE_BEDROCK_LOG_MAX_OBJECTS, 5000, 1, 50000),
    maxObjectBytes: n(env.SIGHTLINE_BEDROCK_LOG_MAX_OBJECT_MB, 50, 1, 500) * 1024 * 1024,
  };
  if (!raw || /^(off|none|0|false)$/i.test(raw)) return { mode: "off", destinations: [], ...base, errors };
  if (/^(auto|on|1|true)$/i.test(raw)) return { mode: "auto", destinations: [], ...base, errors };
  const destinations: LogDestination[] = [];
  for (const part of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const m = /^([a-z]{2}(?:-gov)?-[a-z]+-\d)=s3:\/\/([^/]+)(?:\/(.*))?$/.exec(part);
    if (!m || !BUCKET.test(m[2])) {
      errors.push(`Ignored "${part.slice(0, 80)}": use region=s3://bucket/prefix`);
      continue;
    }
    destinations.push({ region: m[1], bucket: m[2], prefix: (m[3] ?? "").replace(/^\/+|\/+$/g, "") });
  }
  return { mode: destinations.length ? "explicit" : "off", destinations, ...base, errors };
}

export interface InvocationLogSourceStatus {
  accountId: string;
  region: string;
  bucket?: string;
  prefix?: string;
  status: "ok" | "partial" | "not-configured" | "cloudwatch-only" | "denied" | "error";
  objectsRead: number;
  truncated: boolean;
  detail?: string;
}

export interface InvocationLogSummary extends InvocationLogStats {
  mode: "auto" | "explicit";
  sources: InvocationLogSourceStatus[];
  parse: ParseStats;
  /** Slices whose requestMetadata was dropped because the slice cap was reached. */
  collapsedSlices: number;
  /** Rows of the CE query used for the join. */
  note: string;
}

function finding(kind: "perm" | "err" | "info", accountId: string, region: string, what: string, detail: string, actions: string[] = []): Finding {
  const id = `${kind}-${INVOCATION_LOGS_CHECK_ID}-${what.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${accountId}-${region}`;
  if (kind === "perm") {
    return {
      ...permissionFailureFinding({
        checkId: INVOCATION_LOGS_CHECK_ID,
        name: `AI Spend (Bedrock invocation logs) — ${what}`,
        pillar: "cost",
        region,
        accountId,
        err: new Error(detail),
        requiredActions: actions,
      }),
      id,
    };
  }
  return {
    id,
    title: `AI Spend (Bedrock invocation logs): ${what}`,
    severity: "info",
    pillar: "cost",
    region,
    accountId,
    evidence: detail,
    fixGuidance:
      kind === "info"
        ? "Enable Bedrock model invocation logging to an S3 bucket in this Region (Bedrock console → Settings), then re-run the scan. Spend is still shown, just not split by request metadata."
        : "Re-run the scan. Enrichment for this Region is partial; billed totals are unaffected.",
    status: "open",
    checkId: INVOCATION_LOGS_CHECK_ID,
  };
}

/** Resolve the S3 destination for one account × Region. */
async function discoverDestination(
  target: AiSpendTarget,
  region: string,
  clients: InvocationLogClients
): Promise<{ dest?: LogDestination; status?: InvocationLogSourceStatus; finding?: Finding }> {
  try {
    const res = await clients.bedrock(region, target.credentials).send(new GetModelInvocationLoggingConfigurationCommand({}));
    const cfg = res.loggingConfig ?? {};
    const bucket: string | undefined = cfg.s3Config?.bucketName;
    if (bucket) return { dest: { region, bucket, prefix: String(cfg.s3Config?.keyPrefix ?? "").replace(/^\/+|\/+$/g, "") } };
    const cwOnly = Boolean(cfg.cloudWatchConfig?.logGroupName);
    return {
      status: { accountId: target.accountId, region, status: cwOnly ? "cloudwatch-only" : "not-configured", objectsRead: 0, truncated: false, detail: cwOnly ? "Logs go to CloudWatch Logs only; Sightline reads the S3 destination." : "Model invocation logging is not enabled in this Region." },
    };
  } catch (err) {
    const denied = isAccessDenied(err);
    return {
      status: { accountId: target.accountId, region, status: denied ? "denied" : "error", objectsRead: 0, truncated: false, detail: err instanceof Error ? err.message : String(err) },
      finding: denied
        ? finding("perm", target.accountId, region, "Logging configuration", err instanceof Error ? err.message : String(err), ["bedrock:GetModelInvocationLoggingConfiguration"])
        : finding("err", target.accountId, region, "Logging configuration", err instanceof Error ? err.message : String(err)),
    };
  }
}

function days(start: string, end: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += 86400000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

async function readBody(body: unknown): Promise<Buffer> {
  const b = body as { transformToByteArray?: () => Promise<Uint8Array> } | undefined;
  if (b?.transformToByteArray) return Buffer.from(await b.transformToByteArray());
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (typeof body === "string") return Buffer.from(body);
  throw new Error("unreadable S3 object body");
}

/** Read one destination's log objects for the window into the aggregator. */
export async function readDestination(
  target: AiSpendTarget,
  dest: LogDestination,
  window: { start: string; end: string },
  agg: SliceAggregator,
  clients: InvocationLogClients,
  limits: { maxObjects: number; maxObjectBytes: number; budget: { objects: number } }
): Promise<{ status: InvocationLogSourceStatus; findings: Finding[] }> {
  const s3 = clients.s3(dest.region, target.credentials);
  const root = `${dest.prefix ? `${dest.prefix}/` : ""}AWSLogs/${target.accountId}/BedrockModelInvocationLogs/${dest.region}/`;
  const findings: Finding[] = [];
  const status: InvocationLogSourceStatus = { accountId: target.accountId, region: dest.region, bucket: dest.bucket, prefix: dest.prefix, status: "ok", objectsRead: 0, truncated: false };
  const keys: string[] = [];
  try {
    // Day folders cover the window plus its end day (records near midnight land late).
    for (const d of days(window.start, window.end)) {
      const prefix = `${root}${d.slice(0, 4)}/${d.slice(5, 7)}/${d.slice(8, 10)}/`;
      let token: string | undefined;
      let pages = 0;
      do {
        const res = await s3.send(new ListObjectsV2Command({ Bucket: dest.bucket, Prefix: prefix, ContinuationToken: token }));
        for (const o of res.Contents ?? []) {
          const k: string = o.Key ?? "";
          if (!/\.json(\.gz)?$/.test(k) || /\/data\//.test(k.slice(root.length))) continue;
          if ((o.Size ?? 0) > limits.maxObjectBytes) {
            status.truncated = true;
            continue;
          }
          keys.push(k);
        }
        token = res.IsTruncated ? res.NextContinuationToken : undefined;
        pages += 1;
      } while (token && pages < 100);
    }
  } catch (err) {
    const denied = isAccessDenied(err);
    status.status = denied ? "denied" : "error";
    status.detail = err instanceof Error ? err.message : String(err);
    findings.push(
      denied
        ? finding("perm", target.accountId, dest.region, "List log objects", status.detail, ["s3:ListBucket"])
        : finding("err", target.accountId, dest.region, "List log objects", status.detail)
    );
    return { status, findings };
  }
  keys.sort();
  const allowed = Math.max(0, Math.min(keys.length, limits.budget.objects));
  if (allowed < keys.length) status.truncated = true;
  limits.budget.objects -= allowed;
  let failed = 0;
  let deniedErr: unknown;
  const queue = keys.slice(0, allowed);
  const worker = async () => {
    for (let k = queue.shift(); k !== undefined; k = queue.shift()) {
      try {
        const res = await s3.send(new GetObjectCommand({ Bucket: dest.bucket, Key: k }));
        let buf = await readBody(res.Body);
        if (buf[0] === 0x1f && buf[1] === 0x8b) {
          try {
            buf = gunzipSync(buf, { maxOutputLength: limits.maxObjectBytes });
          } catch (e) {
            if (e instanceof RangeError) {
              status.truncated = true; // decompressed size over the cap: skipped, not guessed
              continue;
            }
            throw e;
          }
        }
        agg.addText(buf.toString("utf8"));
        status.objectsRead += 1;
      } catch (err) {
        failed += 1;
        if (isAccessDenied(err)) deniedErr = err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, queue.length) }, worker));
  if (failed) {
    status.status = status.objectsRead ? "partial" : deniedErr ? "denied" : "error";
    status.detail = `${failed} of ${allowed} log objects could not be read`;
    findings.push(
      deniedErr
        ? finding("perm", target.accountId, dest.region, "Read log objects", `${status.detail}: ${deniedErr instanceof Error ? deniedErr.message : String(deniedErr)}`, ["s3:GetObject", "kms:Decrypt (SSE-KMS buckets only)"])
        : finding("err", target.accountId, dest.region, "Read log objects", status.detail)
    );
  } else if (status.truncated) {
    status.status = "partial";
    status.detail = "Object limit reached (SIGHTLINE_BEDROCK_LOG_MAX_OBJECTS) or oversized objects skipped; unread usage stays unsplit.";
  }
  return { status, findings };
}

/** Billed Bedrock rows per day × service × usage type. */
export async function billedBedrockRows(
  ce: Sender,
  window: { start: string; end: string },
  services: string[]
): Promise<BilledRow[]> {
  const out: BilledRow[] = [];
  let token: string | undefined;
  let pages = 0;
  do {
    const res = await ce.send(
      new GetCostAndUsageCommand({
        TimePeriod: { Start: window.start, End: window.end },
        Granularity: "DAILY",
        Metrics: ["UnblendedCost"],
        Filter: { Dimensions: { Key: "SERVICE", Values: services } },
        GroupBy: [{ Type: "DIMENSION", Key: "SERVICE" }, { Type: "DIMENSION", Key: "USAGE_TYPE" }],
        NextPageToken: token,
      })
    );
    for (const rbt of res.ResultsByTime ?? []) {
      const day = rbt.TimePeriod?.Start ?? "";
      for (const g of rbt.Groups ?? []) {
        const cost = Number.parseFloat(g.Metrics?.UnblendedCost?.Amount ?? "");
        if (!Number.isFinite(cost) || cost === 0) continue;
        out.push({ day, service: g.Keys?.[0] ?? "", usageType: g.Keys?.[1] ?? "", cost });
      }
    }
    token = res.NextPageToken;
    pages += 1;
  } while (token && pages < 50);
  return out;
}

const CW_METRIC: Record<TokenKind, string> = {
  input: "InputTokenCount",
  output: "OutputTokenCount",
  cache_read: "CacheReadInputTokenCount",
  cache_write: "CacheWriteInputTokenCount",
};

/** Daily CloudWatch token counts per logged model id: `${day}|${account}|${region}|${bareModelId}|${kind}`. */
export async function cloudWatchDailyTokens(
  cw: Sender,
  accountId: string,
  region: string,
  modelIds: string[],
  window: { start: string; end: string }
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const specs = modelIds.flatMap((id) => TOKEN_KINDS.map((k) => ({ id, k })));
  for (let i = 0; i < specs.length; i += 500) {
    const batch = specs.slice(i, i + 500);
    const queries: MetricDataQuery[] = batch.map((s, j) => ({
      Id: `q${j}`,
      MetricStat: { Metric: { Namespace: "AWS/Bedrock", MetricName: CW_METRIC[s.k], Dimensions: [{ Name: "ModelId", Value: s.id }] }, Period: 86400, Stat: "Sum" },
      ReturnData: true,
    }));
    let token: string | undefined;
    let pages = 0;
    do {
      const res = await cw.send(
        new GetMetricDataCommand({
          MetricDataQueries: queries,
          StartTime: new Date(`${window.start}T00:00:00Z`),
          EndTime: new Date(`${window.end}T00:00:00Z`),
          ScanBy: "TimestampAscending",
          NextToken: token,
        })
      );
      for (const r of res.MetricDataResults ?? []) {
        const spec = batch[Number((r.Id ?? "").slice(1))];
        if (!spec) continue;
        const ts: Date[] = r.Timestamps ?? [];
        const vs: number[] = r.Values ?? [];
        ts.forEach((t, n) => {
          const bare = spec.id.slice(spec.id.lastIndexOf("/") + 1);
          const key = `${new Date(t).toISOString().slice(0, 10)}|${accountId}|${region}|${bare}|${spec.k}`;
          out.set(key, (out.get(key) ?? 0) + (vs[n] ?? 0));
        });
      }
      token = res.NextToken;
      pages += 1;
    } while (token && pages < 20);
  }
  return out;
}

export interface EnrichInput {
  ctx: AiSpendCollectContext;
  config: InvocationLogsConfig;
  window: { start: string; end: string };
  services: string[];
  payerAccountId: string;
  resolveLogModel: (modelId: string) => string | undefined;
  resolveUsageTypeModel: (usageType: string) => string | undefined;
}

export async function enrichFromInvocationLogs(
  input: EnrichInput,
  clients: InvocationLogClients
): Promise<{ records: AiSpendRecord[]; findings: Finding[]; summary?: InvocationLogSummary; status: "ok" | "partial" | "denied" | "skipped"; detail?: string }> {
  const { ctx, config, window } = input;
  const findings: Finding[] = [];
  const sources: InvocationLogSourceStatus[] = [];
  const agg = new SliceAggregator(window);
  const budget = { objects: config.maxObjects };
  for (const target of ctx.targets) {
    for (const region of target.regions) {
      let dest: LogDestination | undefined;
      if (config.mode === "explicit") {
        dest = config.destinations.find((d) => d.region === region);
        if (!dest) continue;
      } else {
        const found = await discoverDestination(target, region, clients);
        if (found.finding) findings.push(found.finding);
        if (found.status) {
          sources.push(found.status);
          continue;
        }
        dest = found.dest;
      }
      if (!dest) continue;
      const r = await readDestination(target, dest, window, agg, clients, { maxObjects: config.maxObjects, maxObjectBytes: config.maxObjectBytes, budget });
      sources.push(r.status);
      findings.push(...r.findings);
    }
  }
  const read = sources.filter((s) => s.bucket);
  if (!read.length) {
    const where = sources.map((x) => `${x.region} (${x.status})`).join(", ");
    return {
      records: [],
      findings,
      status: "skipped",
      detail: `No S3 invocation-log destination Sightline could use${where ? `: ${where}` : ""}. Spend is not split by request.`,
    };
  }
  const slices: UsageSlice[] = [...agg.slices.values()];
  let rows: BilledRow[] = [];
  try {
    rows = await billedBedrockRows(clients.ce(ctx.billingCredentials ?? ctx.targets[0]?.credentials), window, input.services);
  } catch (err) {
    const denied = isAccessDenied(err);
    const msg = err instanceof Error ? err.message : String(err);
    findings.push(denied ? finding("perm", input.payerAccountId, "global", "Billed rows", msg, ["ce:GetCostAndUsage"]) : finding("err", input.payerAccountId, "global", "Billed rows", msg));
    return { records: [], findings, status: denied ? "denied" : "partial", detail: "Logs were read but billed Bedrock rows could not be loaded, so nothing was split." };
  }
  // Coverage from CloudWatch (best effort; without it pools are reported as unverified).
  const cwTokens = new Map<string, number>();
  const byAccountRegion = new Map<string, Set<string>>();
  for (const s of slices) {
    const k = `${s.accountId}|${s.region}`;
    const set = byAccountRegion.get(k) ?? new Set<string>();
    set.add(s.modelId);
    byAccountRegion.set(k, set);
  }
  for (const [k, ids] of byAccountRegion) {
    const [accountId, region] = k.split("|");
    const target = ctx.targets.find((t) => t.accountId === accountId);
    if (!target) continue;
    try {
      const m = await cloudWatchDailyTokens(clients.cw(region, target.credentials), accountId, region, [...ids].sort(), window);
      for (const [mk, v] of m) cwTokens.set(mk, v);
    } catch (err) {
      if (isAccessDenied(err)) findings.push(finding("perm", accountId, region, "Coverage metrics", err instanceof Error ? err.message : String(err), ["cloudwatch:GetMetricData"]));
    }
  }
  const metadataKeys = chooseMetadataKeys(slices, config.metadataKeys);
  const { records, stats } = allocateInvocationCosts({
    slices,
    rows,
    resolveLogModel: input.resolveLogModel,
    resolveUsageTypeModel: input.resolveUsageTypeModel,
    cloudWatchTokens: cwTokens,
    metadataKeys,
    currency: ctx.currency,
    payerAccountId: input.payerAccountId,
  });
  const partial = read.some((s) => s.status !== "ok") || findings.length > 0;
  return {
    records,
    findings,
    status: partial ? "partial" : "ok",
    summary: {
      ...stats,
      mode: config.mode === "explicit" ? "explicit" : "auto",
      sources,
      parse: agg.stats,
      collapsedSlices: agg.collapsed,
      note:
        "Billed Bedrock cost rows are split by logged token share per day, model, token type, Region and inference scope. " +
        "Splits always add back to the billed row; usage the logs do not cover stays unattributed. Batch, provisioned and non-token rows are never split. " +
        "Prompt and completion text is never stored.",
    },
  };
}
