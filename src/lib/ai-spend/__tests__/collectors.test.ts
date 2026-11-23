import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GetCostAndUsageCommand, GetDimensionValuesCommand } from "@aws-sdk/client-cost-explorer";
import { GetMetricDataCommand, ListMetricsCommand } from "@aws-sdk/client-cloudwatch";
import { ListFoundationModelsCommand, ListInferenceProfilesCommand, ListTagsForResourceCommand } from "@aws-sdk/client-bedrock";
import { createBedrockSource, type BedrockClients } from "../sources/bedrock";
import { collectAiSpend } from "../index";
import type { AiSpendCollectContext } from "../types";

const NOW = new Date("2026-10-13T12:00:00Z");
const denied = () => Object.assign(new Error("User is not authorized to perform this action"), { name: "AccessDeniedException" });

interface Calls {
  ce: unknown[];
  cw: unknown[];
  bedrock: unknown[];
}

function mockClients(opts: { denyCe?: boolean; denyCw?: boolean; denyBedrock?: boolean; scope?: "org" } = {}) {
  const calls: Calls = { ce: [], cw: [], bedrock: [] };
  const clients: BedrockClients = {
    ce: () => ({
      send: async (cmd: unknown) => {
        calls.ce.push(cmd);
        if (opts.denyCe) throw denied();
        if (cmd instanceof GetDimensionValuesCommand) {
          return { DimensionValues: [{ Value: "Amazon Bedrock" }, { Value: "Claude Sonnet 4.6 (Amazon Bedrock Edition)" }, { Value: "Amazon Bedrock AgentCore" }] };
        }
        if (cmd instanceof GetCostAndUsageCommand) {
          const g = cmd.input.GroupBy ?? [];
          if (g.length === 2) {
            return {
              ResultsByTime: [
                { TimePeriod: { Start: "2026-10-11" }, Groups: [{ Keys: ["USE1-MistralLarge3-input-tokens", "us-east-1"], Metrics: { UnblendedCost: { Amount: "10" } } }, { Keys: ["USE1-Mystery", "us-east-1"], Metrics: { UnblendedCost: { Amount: "2" } } }] },
                { TimePeriod: { Start: "2026-10-12" }, Groups: [{ Keys: ["USE1-MistralLarge3-input-tokens", "us-east-1"], Metrics: { UnblendedCost: { Amount: "12" } } }] },
              ],
            };
          }
          if (g[0]?.Type === "TAG") {
            return {
              ResultsByTime: [
                { TimePeriod: { Start: "2026-10-11" }, Groups: [{ Keys: ["team$search"], Metrics: { UnblendedCost: { Amount: "9" } } }, { Keys: ["team$"], Metrics: { UnblendedCost: { Amount: "3" } } }] },
                { TimePeriod: { Start: "2026-10-12" }, Groups: [{ Keys: ["team$search"], Metrics: { UnblendedCost: { Amount: "6" } } }] },
              ],
            };
          }
          if (g[0]?.Key === "LINKED_ACCOUNT") {
            return { ResultsByTime: [{ TimePeriod: { Start: "2026-10-11" }, Groups: [{ Keys: ["111111111111"], Metrics: { UnblendedCost: { Amount: "24" } } }] }] };
          }
        }
        throw new Error("unexpected CE call");
      },
    }),
    cw: () => ({
      send: async (cmd: unknown) => {
        calls.cw.push(cmd);
        if (opts.denyCw) throw denied();
        if (cmd instanceof ListMetricsCommand) {
          return {
            Metrics: [
              { Dimensions: [{ Name: "ModelId", Value: "mistral.mistral-large-3-v1:0" }] },
              { Dimensions: [{ Name: "ModelId", Value: "arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/abc" }] },
              { Dimensions: [{ Name: "ModelId", Value: "x" }, { Name: "Other", Value: "y" }] },
            ],
          };
        }
        if (cmd instanceof GetMetricDataCommand) {
          const q = cmd.input.MetricDataQueries ?? [];
          return {
            MetricDataResults: q.map((m) => ({
              Id: m.Id,
              StatusCode: "Complete",
              Values: [m.MetricStat?.Metric?.MetricName === "Invocations" ? 100 : m.MetricStat?.Metric?.MetricName === "InputTokenCount" ? 2e6 : 1e6],
            })),
          };
        }
        throw new Error("unexpected CW call");
      },
    }),
    bedrock: () => ({
      send: async (cmd: unknown) => {
        calls.bedrock.push(cmd);
        if (opts.denyBedrock) throw denied();
        if (cmd instanceof ListFoundationModelsCommand) {
          return {
            modelSummaries: [
              { modelId: "mistral.mistral-large-3-v1:0", modelArn: "arn:aws:bedrock:us-east-1::foundation-model/mistral.mistral-large-3-v1:0", modelName: "Mistral Large 3" },
              { modelId: "mistral.ministral-3-14b", modelArn: "arn:aws:bedrock:us-east-1::foundation-model/mistral.ministral-3-14b", modelName: "Ministral 14B 3.0" },
            ],
          };
        }
        if (cmd instanceof ListInferenceProfilesCommand) {
          assert.equal(cmd.input.typeEquals, "APPLICATION");
          return {
            inferenceProfileSummaries: [
              {
                inferenceProfileArn: "arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/abc",
                inferenceProfileId: "abc",
                inferenceProfileName: "support-bot",
                models: [{ modelArn: "arn:aws:bedrock:us-east-1::foundation-model/mistral.ministral-3-14b" }],
              },
            ],
          };
        }
        if (cmd instanceof ListTagsForResourceCommand) {
          return { tags: [{ key: "team", value: "cx" }, { key: "app", value: "support-bot" }] };
        }
        throw new Error("unexpected Bedrock call");
      },
    }),
  };
  return { clients, calls };
}

const ctx = (over: Partial<AiSpendCollectContext> = {}): AiSpendCollectContext => ({
  targets: [{ accountId: "111111111111", regions: ["us-east-1"] }],
  scope: "account",
  lookbackDays: 30,
  attributionTags: ["team", "app"],
  currency: "USD",
  now: NOW,
  ...over,
});

describe("Bedrock collectors (mocked CE / CloudWatch / Bedrock)", () => {
  it("collects billed lines, token metrics and inference-profile attribution", async () => {
    const { clients, calls } = mockClients();
    const c = await createBedrockSource(clients).collect(ctx());
    assert.equal(c.findings.length, 0);
    // CE filter includes the marketplace "(Amazon Bedrock Edition)" line but not AgentCore.
    const cau = calls.ce.find((x) => x instanceof GetCostAndUsageCommand) as GetCostAndUsageCommand;
    assert.deepEqual(cau.input.Filter?.Dimensions?.Values, ["Amazon Bedrock", "Claude Sonnet 4.6 (Amazon Bedrock Edition)"]);
    assert.equal(cau.input.TimePeriod?.Start, "2026-09-13");
    assert.equal(cau.input.TimePeriod?.End, "2026-10-13");
    const billed = c.records.filter((r) => r.source === "bedrock-cost-explorer" && r.view === "usage");
    assert.equal(billed.length, 3);
    assert.equal(billed.filter((r) => r.model === "Mistral Large 3").length, 2);
    assert.equal(billed.find((r) => r.usageType === "USE1-Mystery")?.model, "unidentified");
    // CloudWatch: one batched GetMetricData call for 2 models × 3 metrics; multi-dim series ignored.
    const gmd = calls.cw.filter((x) => x instanceof GetMetricDataCommand) as GetMetricDataCommand[];
    assert.equal(gmd.length, 1);
    assert.equal(gmd[0].input.MetricDataQueries?.length, 6);
    const metered = c.records.filter((r) => r.source === "bedrock-cloudwatch");
    assert.equal(metered.length, 2);
    const direct = metered.find((r) => r.model === "Mistral Large 3")!;
    assert.equal(direct.inputTokens, 2e6);
    assert.equal(direct.estimatedCost, 2.5); // 2M × 0.5 + 1M × 1.5
    assert.equal(direct.attribution, "unattributed");
    const viaProfile = metered.find((r) => r.modelId?.includes("application-inference-profile"))!;
    assert.equal(viaProfile.model, "Ministral 14B 3.0");
    assert.deepEqual(viaProfile.attribution, { team: "cx", app: "support-bot" });
    // Tag attribution records ("team$" → unattributed).
    const team = c.records.filter((r) => r.view === "attribution" && r.attributionDimension === "team");
    assert.equal(team.length, 3);
    assert.equal(team.filter((r) => r.attribution === "unattributed").length, 1);
  });

  it("org scope also groups by LINKED_ACCOUNT", async () => {
    const { clients } = mockClients();
    const c = await createBedrockSource(clients).collect(ctx({ scope: "organization" }));
    const acc = c.records.filter((r) => r.view === "account");
    assert.equal(acc.length, 1);
    assert.equal(acc[0].accountId, "111111111111");
  });

  it("never calls InvokeModel or any write API", async () => {
    const { clients, calls } = mockClients();
    await createBedrockSource(clients).collect(ctx());
    const names = [...calls.ce, ...calls.cw, ...calls.bedrock].map((c) => (c as object).constructor.name);
    for (const n of names) assert.match(n, /^(Get|List)/, n);
  });

  it("permission denied → info findings, never throws", async () => {
    const { clients } = mockClients({ denyCe: true, denyCw: true, denyBedrock: true });
    const c = await createBedrockSource(clients).collect(ctx());
    assert.equal(c.records.length, 0);
    assert.ok(c.findings.length >= 3);
    for (const f of c.findings) {
      assert.equal(f.severity, "info");
      assert.match(f.fixGuidance, /read-only/);
    }
    const ids = c.findings.map((f) => f.id).join(" ");
    assert.match(ids, /billed-spend/);
    assert.match(ids, /token-metrics/);
    assert.match(ids, /model-catalog/);
    assert.deepEqual(
      c.sources.map((s) => s.status),
      ["denied", "denied"]
    );
    assert.ok(c.findings.some((f) => /ce:GetCostAndUsage/.test(f.fixGuidance)));
    assert.ok(c.findings.some((f) => /cloudwatch:ListMetrics/.test(f.fixGuidance)));
  });

  it("collectAiSpend survives a source that throws", async () => {
    const r = await collectAiSpend(
      { targets: [{ accountId: "111111111111", regions: ["us-east-1"] }], scope: "account", currency: "USD", now: NOW },
      [{ id: "boom", provider: "x", requiredPermissions: [], collect: async () => { throw new Error("kaput"); } }]
    );
    assert.equal(r.summary.total, 0);
    assert.equal(r.findings[0].severity, "info");
    assert.match(r.findings[0].evidence as string, /kaput/);
  });

  it("end to end with mocks: summary, reconciliation and attribution", async () => {
    const { clients } = mockClients();
    const r = await collectAiSpend(
      { targets: [{ accountId: "111111111111", regions: ["us-east-1"] }], scope: "account", currency: "USD", now: NOW, attributionTags: ["team"] },
      [createBedrockSource(clients)]
    );
    assert.equal(r.summary.total, 24);
    assert.equal(r.summary.reconciliation.billed, 24);
    assert.equal(r.summary.reconciliation.estimated, 3.1); // 2.5 + (2M×0.2 + 1M×0.2)
    assert.equal(r.summary.reconciliation.gap, 20.9);
    const team = r.summary.byAttribution.find((a) => a.dimension === "team")!;
    assert.equal(team.unattributedCost, 9); // 3 tagged-empty + 6 not covered by tag rows
    assert.equal(team.buckets.find((b) => b.key === "search")?.billedCost, 15);
    assert.equal(r.summary.daily.length, 2);
  });
});
