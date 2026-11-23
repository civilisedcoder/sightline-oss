import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import path from "node:path";
import { GetCostAndUsageCommand, GetDimensionValuesCommand } from "@aws-sdk/client-cost-explorer";
import { GetMetricDataCommand, ListMetricsCommand } from "@aws-sdk/client-cloudwatch";
import { GetModelInvocationLoggingConfigurationCommand, ListFoundationModelsCommand, ListInferenceProfilesCommand } from "@aws-sdk/client-bedrock";
import { GetObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { createBedrockSource, type BedrockClients } from "../sources/bedrock";
import { collectAiSpend } from "../index";
import { summariseAiSpend } from "../summarise";
import {
  bareModelId,
  foundationModelId,
  inferenceScope,
  marketplaceModelName,
  normalisePrincipal,
  parseInvocationLine,
  regionFromUsageType,
  shapeFromUsageType,
  SliceAggregator,
  type UsageSlice,
} from "../sources/bedrock/invocation-logs/parse";
import { allocateInvocationCosts, chooseMetadataKeys, OTHER_LABEL, PRINCIPAL_DIM, type BilledRow } from "../sources/bedrock/invocation-logs/allocate";
import { invocationLogsConfig, type InvocationLogsConfig } from "../sources/bedrock/invocation-logs/collect";

const ACCT = "111111111111";
const SECRET = "TOP-SECRET-PROMPT-TEXT";

function logLine(o: {
  ts?: string;
  modelId?: string;
  region?: string;
  arn?: string;
  meta?: Record<string, string>;
  input?: number;
  output?: number;
  cacheRead?: number;
}): string {
  return JSON.stringify({
    schemaType: "ModelInvocationLog",
    schemaVersion: "1.0",
    timestamp: o.ts ?? "2026-10-11T12:00:00Z",
    accountId: ACCT,
    region: o.region ?? "us-east-1",
    requestId: "r-1",
    operation: "Converse",
    modelId: o.modelId ?? "anthropic.claude-sonnet-4-6-v1:0",
    identity: { arn: o.arn ?? `arn:aws:sts::${ACCT}:assumed-role/app-role/worker-1` },
    ...(o.meta ? { requestMetadata: o.meta } : {}),
    input: { inputContentType: "application/json", inputBodyJson: { messages: [{ content: SECRET }] }, inputTokenCount: o.input ?? 0, ...(o.cacheRead ? { cacheReadInputTokenCount: o.cacheRead } : {}) },
    output: { outputContentType: "application/json", outputBodyJson: { text: SECRET }, outputTokenCount: o.output ?? 0 },
  });
}

function slice(over: Omit<Partial<UsageSlice>, "tokens"> & { tokens?: Partial<UsageSlice["tokens"]> }): UsageSlice {
  const modelId = over.modelId ?? "anthropic.claude-sonnet-4-6-v1:0";
  return {
    day: "2026-10-11",
    accountId: ACCT,
    region: "us-east-1",
    modelId,
    bareModelId: bareModelId(modelId),
    scope: inferenceScope(modelId),
    metadata: {},
    invocations: 1,
    ...over,
    tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0, ...(over.tokens ?? {}) },
  };
}

const resolveLogModel = (id: string) => (/claude-sonnet-4-6/.test(id) ? "Claude Sonnet 4.6" : /mistral-large-3/.test(id) ? "Mistral Large 3" : undefined);
const resolveUsageTypeModel = (ut: string) => (/MistralLarge3/.test(ut) ? "Mistral Large 3" : undefined);
const CLAUDE_SVC = "Claude Sonnet 4.6 (Amazon Bedrock Edition)";
const sumCost = (rs: { cost?: number }[]) => Math.round(rs.reduce((a, r) => a + (r.cost ?? 0), 0) * 100) / 100;

describe("Bedrock invocation logs: parsing", () => {
  it("keeps metadata and token counts only, never the prompt or completion body", () => {
    const p = parseInvocationLine(logLine({ meta: { team: "search" }, input: 10, output: 20, cacheRead: 5 }));
    assert.ok(typeof p !== "string");
    assert.equal(p.day, "2026-10-11");
    assert.deepEqual(p.tokens, { input: 10, output: 20, cache_read: 5, cache_write: 0 });
    assert.deepEqual(p.metadata, { team: "search" });
    assert.equal(p.principal, "app-role/worker-1");
    assert.doesNotMatch(JSON.stringify(p), new RegExp(SECRET));
  });

  it("reports skip reasons and applies the window", () => {
    assert.equal(parseInvocationLine("{not json"), "malformed");
    assert.equal(parseInvocationLine(JSON.stringify({ schemaType: "Other" })), "not-invocation-log");
    assert.equal(parseInvocationLine(JSON.stringify({ schemaType: "ModelInvocationLog", timestamp: "2026-10-11T00:00:00Z" })), "missing-fields");
    assert.equal(parseInvocationLine(logLine({ input: 0, output: 0 })), "no-tokens");
    assert.equal(parseInvocationLine(logLine({ input: 1, ts: "2026-10-13T00:00:00Z" }), { start: "2026-09-13", end: "2026-10-13" }), "outside-window");
    const agg = new SliceAggregator({ start: "2026-09-13", end: "2026-10-13" });
    agg.addText([logLine({ input: 1 }), logLine({ input: 2 }), "", "garbage", logLine({ input: 3, meta: { team: "a" } })].join("\n"));
    assert.equal(agg.stats.lines, 4);
    assert.equal(agg.stats.kept, 3);
    assert.equal(agg.stats.skipped.malformed, 1);
    assert.equal(agg.slices.size, 2);
    const plain = [...agg.slices.values()].find((s) => !Object.keys(s.metadata).length)!;
    assert.equal(plain.invocations, 2);
    assert.equal(plain.tokens.input, 3);
  });

  it("caps distinct slices by dropping metadata from new ones", () => {
    const agg = new SliceAggregator(undefined, 2);
    for (const c of ["a", "b", "c", "d"]) agg.addText(logLine({ input: 1, meta: { customer: c } }));
    assert.equal(agg.slices.size, 3);
    assert.equal(agg.collapsed, 2);
  });

  it("normalises IAM principals like the Vantage principal_id", () => {
    assert.equal(normalisePrincipal(`arn:aws:sts::${ACCT}:assumed-role/AWSReservedSSO_Admin_abc123/jane.doe`), "jane.doe");
    assert.equal(normalisePrincipal(`arn:aws:sts::${ACCT}:assumed-role/my-role/session-name`), "my-role/session-name");
    assert.equal(normalisePrincipal(`arn:aws:iam::${ACCT}:user/alice`), "alice");
    assert.equal(normalisePrincipal(`arn:aws:iam::${ACCT}:role/service-role/batch`), "batch");
    assert.equal(normalisePrincipal("weird-principal"), "weird-principal");
    assert.equal(normalisePrincipal(undefined), undefined);
  });

  it("normalises model ids and inference scope", () => {
    const arn = `arn:aws:bedrock:us-west-2:${ACCT}:inference-profile/global.anthropic.claude-opus-4-5-20251101-v1:0`;
    assert.equal(bareModelId(arn), "global.anthropic.claude-opus-4-5-20251101-v1:0");
    assert.equal(foundationModelId(arn), "anthropic.claude-opus-4-5-20251101-v1:0");
    assert.equal(inferenceScope(arn), "global");
    assert.equal(inferenceScope("us.anthropic.claude-sonnet-4-6-v1:0"), "regional");
  });

  it("reads token kind, tier, scope and Region from usage types without guessing", () => {
    assert.deepEqual(shapeFromUsageType("USE1-MP:USE1_InputTokenCount-Units"), { region: "us-east-1", kind: "input" });
    assert.deepEqual(shapeFromUsageType("EUW2-MP:EUW2_CacheReadInputTokenCount-Units"), { region: "eu-west-2", kind: "cache_read" });
    assert.deepEqual(shapeFromUsageType("USW2-NovaLite-output-tokens"), { region: "us-west-2", kind: "output" });
    assert.deepEqual(shapeFromUsageType("USE1-Claude-input-tokens-global"), { region: "us-east-1", kind: "input", scope: "global" });
    assert.equal(shapeFromUsageType("USE1-NovaLite-batch-input-tokens").pass, "batch");
    assert.equal(shapeFromUsageType("USE1-Claude-ModelUnits-Hours").pass, "non-standard-tier");
    assert.equal(shapeFromUsageType("USE1-KnowledgeBase-Requests").pass, "not-token-usage");
    assert.equal(regionFromUsageType("XYZ9-Thing"), undefined);
    assert.equal(marketplaceModelName(CLAUDE_SVC), "Claude Sonnet 4.6");
    assert.equal(marketplaceModelName("Amazon Bedrock"), undefined);
  });

  it("parses the env config and rejects malformed destinations", () => {
    assert.equal(invocationLogsConfig({} as NodeJS.ProcessEnv).mode, "off");
    assert.equal(invocationLogsConfig({ SIGHTLINE_BEDROCK_INVOCATION_LOGS: "auto" } as unknown as NodeJS.ProcessEnv).mode, "auto");
    const c = invocationLogsConfig({
      SIGHTLINE_BEDROCK_INVOCATION_LOGS: "us-east-1=s3://my-logs/bedrock/,eu-west-2=s3://other-logs,bad=s3://x",
      SIGHTLINE_BEDROCK_LOG_METADATA_KEYS: "team, customer_id,bad\u0001key",
    } as unknown as NodeJS.ProcessEnv);
    assert.equal(c.mode, "explicit");
    assert.deepEqual(c.destinations, [
      { region: "us-east-1", bucket: "my-logs", prefix: "bedrock" },
      { region: "eu-west-2", bucket: "other-logs", prefix: "" },
    ]);
    assert.equal(c.errors.length, 1);
    assert.deepEqual(c.metadataKeys, ["team", "customer_id"]);
  });
});

describe("Bedrock invocation logs: join and split", () => {
  const base = { resolveLogModel, resolveUsageTypeModel, currency: "USD", payerAccountId: ACCT };

  it("splits each billed row by token share and reconciles to the cent", () => {
    const slices = [
      slice({ metadata: { team: "search" }, tokens: { input: 3000, output: 1000 } }),
      slice({ metadata: { team: "support" }, principal: "bot/1", tokens: { input: 1000, output: 3000 } }),
    ];
    const rows: BilledRow[] = [
      { day: "2026-10-11", service: CLAUDE_SVC, usageType: "USE1-MP:USE1_InputTokenCount-Units", cost: 30 },
      { day: "2026-10-11", service: CLAUDE_SVC, usageType: "USE1-MP:USE1_OutputTokenCount-Units", cost: 60 },
    ];
    const { records, stats } = allocateInvocationCosts({ ...base, slices, rows, metadataKeys: ["team"] });
    const team = records.filter((r) => r.attributionDimension === "invocation:team");
    const by = (label: string) => sumCost(team.filter((r) => r.attribution !== "unattributed" && r.attribution[`invocation:team`] === label));
    assert.equal(by("search"), 37.5);
    assert.equal(by("support"), 52.5);
    assert.equal(sumCost(team), 90);
    // Principal dimension carries the same total; slices without a principal are unattributed.
    const pr = records.filter((r) => r.attributionDimension === PRINCIPAL_DIM);
    assert.equal(sumCost(pr), 90);
    assert.equal(sumCost(pr.filter((r) => r.attribution === "unattributed")), 37.5);
    assert.equal(stats.rowsMatched, 2);
    assert.equal(stats.costEnriched, 90);
    assert.equal(stats.costLeftover, 0);
    assert.equal(stats.tokensKept, stats.tokensLogged);
    assert.equal(stats.pools.unverified, 2);
    for (const r of records) assert.equal(r.source, "bedrock-invocation-logs");
  });

  it("leaves usage the logs do not cover on a leftover row (CloudWatch counted more)", () => {
    const slices = [slice({ modelId: "mistral.mistral-large-3-v1:0", metadata: { team: "a" }, tokens: { input: 1000 } })];
    const rows: BilledRow[] = [{ day: "2026-10-11", service: "Amazon Bedrock", usageType: "USE1-MistralLarge3-input-tokens", cost: 10 }];
    const cw = new Map([[`2026-10-11|${ACCT}|us-east-1|mistral.mistral-large-3-v1:0|input`, 4000]]);
    const { records, stats } = allocateInvocationCosts({ ...base, slices, rows, metadataKeys: ["team"], cloudWatchTokens: cw });
    const team = records.filter((r) => r.attributionDimension === "invocation:team");
    assert.equal(sumCost(team.filter((r) => r.attribution !== "unattributed")), 2.5);
    assert.equal(sumCost(team.filter((r) => r.attribution === "unattributed")), 7.5);
    assert.equal(stats.costLeftover, 7.5);
    assert.equal(stats.pools.verified, 1);
  });

  it("never splits batch, provisioned, non-token or unknown-model rows, or rows without logs", () => {
    const slices = [slice({ modelId: "mistral.mistral-large-3-v1:0", tokens: { input: 10 } })];
    const rows: BilledRow[] = [
      { day: "2026-10-11", service: "Amazon Bedrock", usageType: "USE1-MistralLarge3-batch-input-tokens", cost: 5 },
      { day: "2026-10-11", service: "Amazon Bedrock", usageType: "USE1-Mystery-input-tokens", cost: 4 },
      { day: "2026-10-11", service: "Amazon Bedrock", usageType: "USE1-ModelUnits-Hours", cost: 3 },
      { day: "2026-10-11", service: "Amazon Bedrock", usageType: "USE1-MistralLarge3-output-tokens", cost: 2 },
      { day: "2026-10-12", service: "Amazon Bedrock", usageType: "USE1-MistralLarge3-input-tokens", cost: 1 },
    ];
    const { records, stats } = allocateInvocationCosts({ ...base, slices, rows, metadataKeys: [] });
    assert.equal(records.length, 0);
    assert.equal(stats.rowsMatched, 0);
    assert.equal(stats.passThrough.batch.cost, 5);
    assert.equal(stats.passThrough["unknown-model"].cost, 4);
    assert.equal(stats.passThrough["non-standard-tier"].cost, 3);
    assert.equal(stats.passThrough["no-matching-logs"].cost, 3); // output with no output tokens + other day
    assert.equal(stats.costPassThrough, 15);
  });

  it("matches Region exactly and lets exactly qualified rows claim their slices first", () => {
    const slices = [
      slice({ region: "us-east-1", metadata: { team: "east" }, tokens: { input: 100 } }),
      slice({ region: "eu-west-2", metadata: { team: "west" }, tokens: { input: 100 } }),
    ];
    const rows: BilledRow[] = [
      { day: "2026-10-11", service: CLAUDE_SVC, usageType: "USE1-MP:USE1_InputTokenCount-Units", cost: 10 },
      { day: "2026-10-11", service: CLAUDE_SVC, usageType: "XYZ9-MP:InputTokenCount-Units", cost: 6 }, // Region unknown: wildcard
    ];
    const { records } = allocateInvocationCosts({ ...base, slices, rows, metadataKeys: ["team"] });
    const team = records.filter((r) => r.attributionDimension === "invocation:team");
    const by = (l: string) => sumCost(team.filter((r) => r.attribution !== "unattributed" && r.attribution["invocation:team"] === l));
    assert.equal(by("east"), 10);
    assert.equal(by("west"), 6);
  });

  it("joins global inference-profile usage to global rows only when such rows exist", () => {
    const slices = [
      slice({ modelId: "global.anthropic.claude-sonnet-4-6-v1:0", metadata: { team: "g" }, tokens: { input: 100 } }),
      slice({ modelId: "us.anthropic.claude-sonnet-4-6-v1:0", metadata: { team: "r" }, tokens: { input: 100 } }),
    ];
    const rows: BilledRow[] = [
      { day: "2026-10-11", service: CLAUDE_SVC, usageType: "USE1-MP:USE1_InputTokenCount-Units-Global", cost: 8 },
      { day: "2026-10-11", service: CLAUDE_SVC, usageType: "USE1-MP:USE1_InputTokenCount-Units", cost: 4 },
    ];
    const { records } = allocateInvocationCosts({ ...base, slices, rows, metadataKeys: ["team"] });
    const team = records.filter((r) => r.attributionDimension === "invocation:team");
    const by = (l: string) => sumCost(team.filter((r) => r.attribution !== "unattributed" && r.attribution["invocation:team"] === l));
    assert.equal(by("g"), 8);
    assert.equal(by("r"), 4);
  });

  it("caps label cardinality and picks the heaviest metadata keys", () => {
    const slices = ["a", "b", "c"].map((c, i) => slice({ metadata: { customer: c, env: "prod" }, tokens: { input: (i + 1) * 100 } }));
    assert.deepEqual(chooseMetadataKeys(slices, []), ["customer", "env"]);
    assert.deepEqual(chooseMetadataKeys(slices, ["env"]), ["env"]);
    const rows: BilledRow[] = [{ day: "2026-10-11", service: CLAUDE_SVC, usageType: "USE1-MP:USE1_InputTokenCount-Units", cost: 6 }];
    const { records } = allocateInvocationCosts({ ...base, slices, rows, metadataKeys: ["customer"], maxLabels: 2 });
    const labels = records.filter((r) => r.attributionDimension === "invocation:customer").map((r) => (r.attribution === "unattributed" ? "-" : r.attribution["invocation:customer"]));
    assert.deepEqual(labels.sort(), [OTHER_LABEL, "b", "c"].sort());
  });

  it("is namespaced so a cost-allocation tag with the same key is never double counted", () => {
    const slices = [slice({ metadata: { team: "search" }, tokens: { input: 100 } })];
    const rows: BilledRow[] = [{ day: "2026-10-11", service: CLAUDE_SVC, usageType: "USE1-MP:USE1_InputTokenCount-Units", cost: 10 }];
    const { records } = allocateInvocationCosts({ ...base, slices, rows, metadataKeys: ["team"] });
    const usage = { source: "bedrock-cost-explorer" as const, view: "usage" as const, provider: "aws-bedrock", model: "Claude Sonnet 4.6", region: "us-east-1", accountId: ACCT, period: "2026-10-11", cost: 10, currency: "USD", attribution: "unattributed" as const, dedupeKey: "u" };
    const tag = { ...usage, view: "attribution" as const, attributionDimension: "team", attribution: { team: "platform" }, dedupeKey: "t" };
    const s = summariseAiSpend({ records: [usage, tag, ...records], currency: "USD", window: { start: "2026-09-13", end: "2026-10-13", days: 30 }, attributionTags: ["team"] });
    assert.equal(s.total, 10);
    assert.equal(s.byAttribution.find((a) => a.dimension === "team")?.buckets[0].billedCost, 10);
    const inv = s.byAttribution.find((a) => a.dimension === "invocation:team")!;
    assert.equal(inv.buckets.find((b) => b.key === "search")?.billedCost, 10);
    assert.equal(inv.unattributedCost, 0);
  });
});

// ── Collector with mocked AWS clients ───────────────────────────────────────

const NOW = new Date("2026-10-13T12:00:00Z");
const denied = () => Object.assign(new Error("User is not authorized to perform s3:GetObject"), { name: "AccessDenied" });

function mocks(opts: { denyS3Get?: boolean; noLogging?: boolean } = {}) {
  const calls: unknown[] = [];
  const objectBody = gzipSync(
    [
      logLine({ meta: { team: "search" }, input: 3000, output: 1000 }),
      logLine({ meta: { team: "support" }, input: 1000, output: 3000, modelId: "us.anthropic.claude-sonnet-4-6-v1:0" }),
      logLine({ modelId: "mistral.mistral-large-3-v1:0", arn: `arn:aws:iam::${ACCT}:user/alice`, input: 1000 }),
    ].join("\n")
  );
  const root = `bedrock/AWSLogs/${ACCT}/BedrockModelInvocationLogs/us-east-1/`;
  const ceRows: [string, string, number][] = [
    [CLAUDE_SVC, "USE1-MP:USE1_InputTokenCount-Units", 30],
    [CLAUDE_SVC, "USE1-MP:USE1_OutputTokenCount-Units", 60],
    ["Amazon Bedrock", "USE1-MistralLarge3-input-tokens", 10],
    ["Amazon Bedrock", "USE1-MistralLarge3-batch-input-tokens", 5],
  ];
  const clients: BedrockClients = {
    ce: () => ({
      send: async (cmd: unknown) => {
        calls.push(cmd);
        if (cmd instanceof GetDimensionValuesCommand) return { DimensionValues: [{ Value: "Amazon Bedrock" }, { Value: CLAUDE_SVC }] };
        if (cmd instanceof GetCostAndUsageCommand) {
          const g = cmd.input.GroupBy ?? [];
          if (g[0]?.Key === "SERVICE") {
            return { ResultsByTime: [{ TimePeriod: { Start: "2026-10-11" }, Groups: ceRows.map(([s, u, c]) => ({ Keys: [s, u], Metrics: { UnblendedCost: { Amount: String(c) } } })) }] };
          }
          if (g[0]?.Key === "USAGE_TYPE") {
            return { ResultsByTime: [{ TimePeriod: { Start: "2026-10-11" }, Groups: ceRows.map(([, u, c]) => ({ Keys: [u, "us-east-1"], Metrics: { UnblendedCost: { Amount: String(c) } } })) }] };
          }
        }
        throw new Error("unexpected CE call");
      },
    }),
    cw: () => ({
      send: async (cmd: unknown) => {
        calls.push(cmd);
        if (cmd instanceof ListMetricsCommand) return { Metrics: [] };
        if (cmd instanceof GetMetricDataCommand) {
          return {
            MetricDataResults: (cmd.input.MetricDataQueries ?? []).map((q) => {
              const id = q.MetricStat?.Metric?.Dimensions?.[0]?.Value ?? "";
              const name = q.MetricStat?.Metric?.MetricName;
              // Mistral: CloudWatch saw 2000 input tokens, logs hold 1000 → half stays unattributed.
              const v = /mistral/.test(id) && name === "InputTokenCount" ? 2000 : undefined;
              return { Id: q.Id, StatusCode: "Complete", Timestamps: v ? [new Date("2026-10-11T00:00:00Z")] : [], Values: v ? [v] : [] };
            }),
          };
        }
        throw new Error("unexpected CW call");
      },
    }),
    bedrock: () => ({
      send: async (cmd: unknown) => {
        calls.push(cmd);
        if (cmd instanceof ListFoundationModelsCommand) {
          return {
            modelSummaries: [
              { modelId: "anthropic.claude-sonnet-4-6-v1:0", modelName: "Claude Sonnet 4.6" },
              { modelId: "mistral.mistral-large-3-v1:0", modelName: "Mistral Large 3" },
            ],
          };
        }
        if (cmd instanceof ListInferenceProfilesCommand) return { inferenceProfileSummaries: [] };
        if (cmd instanceof GetModelInvocationLoggingConfigurationCommand) {
          return opts.noLogging ? {} : { loggingConfig: { s3Config: { bucketName: "logs-bucket", keyPrefix: "bedrock/" }, textDataDeliveryEnabled: true } };
        }
        throw new Error("unexpected Bedrock call");
      },
    }),
    s3: () => ({
      send: async (cmd: unknown) => {
        calls.push(cmd);
        if (cmd instanceof ListObjectsV2Command) {
          assert.equal(cmd.input.Bucket, "logs-bucket");
          assert.ok(cmd.input.Prefix?.startsWith(root), cmd.input.Prefix);
          if (cmd.input.Prefix === `${root}2026/10/11/`) {
            return { Contents: [{ Key: `${root}2026/10/11/12/a.json.gz`, Size: objectBody.length }, { Key: `${root}2026/10/11/data/big.json`, Size: 10 }, { Key: `${root}2026/10/11/12/readme.txt`, Size: 1 }] };
          }
          return { Contents: [] };
        }
        if (cmd instanceof GetObjectCommand) {
          assert.equal(cmd.input.Key, `${root}2026/10/11/12/a.json.gz`);
          if (opts.denyS3Get) throw denied();
          return { Body: { transformToByteArray: async () => new Uint8Array(objectBody) } };
        }
        throw new Error("unexpected S3 call");
      },
    }),
  };
  return { clients, calls };
}

const cfg = (over: Partial<InvocationLogsConfig> = {}) => (): InvocationLogsConfig => ({
  mode: "auto",
  destinations: [],
  metadataKeys: [],
  maxObjects: 100,
  maxObjectBytes: 1024 * 1024,
  ...over,
});
const run = (clients: BedrockClients, c = cfg()) =>
  collectAiSpend(
    { targets: [{ accountId: ACCT, regions: ["us-east-1"] }], scope: "account", currency: "USD", now: NOW, attributionTags: [] },
    [createBedrockSource(clients, c)]
  );

describe("Bedrock invocation logs: collector (mocked AWS)", () => {
  it("is off by default: no logging-config, S3 or extra CE calls", async () => {
    const { clients, calls } = mocks();
    const r = await run(clients, () => ({ ...cfg()(), mode: "off" }));
    assert.equal(r.invocationLogs, undefined);
    assert.ok(!calls.some((c) => c instanceof GetModelInvocationLoggingConfigurationCommand || c instanceof ListObjectsV2Command));
    assert.equal(calls.filter((c) => c instanceof GetCostAndUsageCommand).length, 1);
  });

  it("discovers the S3 destination, splits billed Bedrock spend by request metadata and principal", async () => {
    const { clients, calls } = mocks();
    const r = await run(clients);
    assert.equal(r.summary.total, 105);
    const team = r.summary.byAttribution.find((a) => a.dimension === "invocation:team")!;
    assert.equal(team.buckets.find((b) => b.key === "search")?.billedCost, 37.5);
    assert.equal(team.buckets.find((b) => b.key === "support")?.billedCost, 52.5);
    // Mistral: 5 split (no team key) + 5 leftover (CloudWatch saw 2×) + 5 batch never split.
    assert.equal(team.unattributedCost, 15);
    const pr = r.summary.byAttribution.find((a) => a.dimension === PRINCIPAL_DIM)!;
    assert.equal(pr.buckets.find((b) => b.key === "app-role/worker-1")?.billedCost, 90);
    assert.equal(pr.buckets.find((b) => b.key === "alice")?.billedCost, 5);
    const s = r.invocationLogs!;
    assert.equal(s.mode, "auto");
    assert.deepEqual(s.sources.map((x) => [x.bucket, x.prefix, x.status, x.objectsRead]), [["logs-bucket", "bedrock", "ok", 1]]);
    assert.equal(s.parse.kept, 3);
    assert.equal(s.costEnriched, 95);
    assert.equal(s.costLeftover, 5);
    assert.equal(s.passThrough.batch.cost, 5);
    assert.equal(s.pools.verified, 1);
    assert.ok(r.sources.some((x) => x.kind === "bedrock-invocation-logs" && x.status === "ok"));
    // Read-only, and the large-body data/ objects are never fetched.
    for (const c of calls) assert.match((c as object).constructor.name, /^(Get|List)/);
    assert.equal(calls.filter((c) => c instanceof GetObjectCommand).length, 1);
    // Prompt / completion text never reaches the result.
    assert.doesNotMatch(JSON.stringify(r), new RegExp(SECRET));
  });

  it("explicit destinations skip discovery", async () => {
    const { clients, calls } = mocks();
    const r = await run(clients, cfg({ mode: "explicit", destinations: [{ region: "us-east-1", bucket: "logs-bucket", prefix: "bedrock" }] }));
    assert.ok(!calls.some((c) => c instanceof GetModelInvocationLoggingConfigurationCommand));
    assert.equal(r.invocationLogs?.mode, "explicit");
    assert.equal(r.invocationLogs?.costEnriched, 95);
  });

  it("logging not enabled → skipped with a status, totals unchanged", async () => {
    const { clients } = mocks({ noLogging: true });
    const r = await run(clients);
    assert.equal(r.summary.total, 105);
    assert.equal(r.invocationLogs, undefined);
    const src = r.sources.find((x) => x.kind === "bedrock-invocation-logs")!;
    assert.equal(src.status, "skipped");
  });

  it("S3 access denied → info finding naming s3:GetObject, never throws", async () => {
    const { clients } = mocks({ denyS3Get: true });
    const r = await run(clients);
    assert.equal(r.summary.total, 105);
    const f = r.findings.find((x) => x.checkId === "ai-spend.bedrock-invocation-logs")!;
    assert.equal(f.severity, "info");
    assert.match(f.fixGuidance, /s3:GetObject/);
    assert.equal(r.invocationLogs?.sources[0].status, "denied");
    assert.equal(r.invocationLogs?.costEnriched, 0);
  });
});

describe("Bedrock invocation logs: IAM templates", () => {
  const files = [
    "deploy/customer-role/sightline-read-only-role.yaml",
    "deploy/llm-bedrock-role/sightline-bedrock-read-only-role.yaml",
    "deploy/in-account/cloudformation/sightline-scanner.yaml",
    "deploy/in-account/cloudformation/sightline-member-role.yaml",
    "deploy/in-account/terraform/main.tf",
    "deploy/in-account/terraform/member-role/main.tf",
    "scripts/floci/seed.sh",
  ];
  it("every template scopes reads to this account's log prefix, denies data/ bodies, and is opt-in", () => {
    for (const f of files) {
      const t = readFileSync(path.join(process.cwd(), f), "utf8");
      for (const sid of ["BedrockInvocationLoggingConfigRead", "BedrockInvocationLogsList", "BedrockInvocationLogsRead", "NeverReadLargeBodyObjects"]) assert.match(t, new RegExp(sid), `${f}: ${sid}`);
      assert.match(t, /\*AWSLogs\/[^/]+\/BedrockModelInvocationLogs\/\*/, f);
      assert.match(t, /\*BedrockModelInvocationLogs\/\*\/data\/\*/, f);
      assert.doesNotMatch(t, /s3:(PutObject|DeleteObject|PutBucket)/, f);
      if (f.endsWith(".yaml")) assert.match(t, /BedrockInvocationLogBucket:\n\s+Type: String\n\s+Default: ""/, f);
      if (f.endsWith(".tf")) assert.match(t, /count\s+= var\.bedrock_invocation_log_bucket == "" \? 0 : 1/, f);
    }
  });
});

describe("Bedrock invocation logs: demo sample", () => {
  it("the sample split reconciles to the sample Claude bill and shows per-feature spend", async () => {
    const { fixtureAiSpend } = await import("../index");
    const r = fixtureAiSpend({ scope: "account", accounts: [{ accountId: ACCT }], payerAccountId: ACCT, currency: "USD", now: NOW });
    const logs = r.invocationLogs!;
    const claude = r.summary.byModel.find((b) => b.key === "Claude Sonnet 4.6")!.billedCost;
    assert.ok(Math.abs(logs.costEnriched + logs.costLeftover - claude) < 0.01, `${logs.costEnriched} + ${logs.costLeftover} vs ${claude}`);
    assert.ok(logs.costLeftover > 0);
    const feature = r.summary.byAttribution.find((a) => a.dimension === "invocation:feature")!;
    assert.deepEqual(feature.buckets.filter((b) => b.key !== "unattributed").map((b) => b.key), ["code-review", "pr-summary"]);
    assert.equal(r.summary.total, Math.round(r.summary.byModel.reduce((a, b) => a + b.billedCost, 0) * 100) / 100);
  });
});
