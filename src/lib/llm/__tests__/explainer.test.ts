import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import { explainOpportunity } from "@/lib/llm/explain/explainer";
import { createMemoryExplanationCache } from "@/lib/llm/explain/cache";
import { buildExplainPayload, buildExplainUserMessage, scrubText } from "@/lib/llm/explain/payload";
import { checkExplanationFigures, REMOVED_FIGURE } from "@/lib/llm/explain/figures";
import { parseExplanation, type Explanation } from "@/lib/llm/explain/schema";
import { isCostOpportunityLike, rememberOpportunities, getRememberedOpportunity } from "@/lib/llm/explain/opportunity-registry";
import { LlmDisabledError, LlmError } from "@/lib/llm/errors";
import type { LlmCompleteRequest, LlmProvider } from "@/lib/llm/types";

function opportunity(overrides: Partial<CostOpportunity> = {}): CostOpportunity {
  return {
    id: "ebs-vol-0abc123def4567890",
    resource: {
      arn: "arn:aws:ec2:eu-west-1:123456789012:volume/vol-0abc123def4567890",
      id: "vol-0abc123def4567890",
      type: "AWS::EC2::Volume",
      accountId: "123456789012",
      accountName: "prod-payments",
      region: "eu-west-1",
      tags: { Owner: "alice@example.com", CostCentre: "cc-42" },
      owner: "alice@example.com",
    },
    economics: {
      currentMonthlyCost: 52.4,
      estimatedMonthlySaving: 52.4,
      estimatedAnnualSaving: 628.8,
      savingPercent: 100,
      currency: "GBP",
    },
    analysis: { category: "idle", confidence: 0.9, risk: "very-low", effort: "minutes", lookbackDays: 0 },
    evidence: [
      {
        summary:
          "Volume vol-0abc123def4567890 status=available sizeGiB=500 in account 123456789012 (role arn:aws:iam::123456789012:role/SightlineReadOnly, ExternalId: ext-SECRET-9f8e)",
        raw: { VolumeId: "vol-0abc123def4567890", Size: 500, Secret: "raw-do-not-send" },
        links: ["https://console.aws.amazon.com/ec2/home#Volumes"],
      },
    ],
    recommendation: {
      summary: "Snapshot and delete the unattached volume",
      reasoning: "Unattached for the lookback window",
      implementation: "aws ec2 create-snapshot then delete-volume",
    },
    checkId: "ec2.unattached-ebs-volumes",
    status: "open",
    ...overrides,
  };
}

const goodExplanation: Explanation = {
  summary: "This 500 GiB volume is not attached to anything and costs £52.40/month.",
  whyWaste: "Unattached EBS volumes are billed for provisioned storage whether used or not.",
  risks: ["Data on the volume may still be needed."],
  verificationSteps: ["Confirm no instance or AMI depends on the volume.", "Take a snapshot first."],
  nextAction: "Snapshot it, then delete it to save £628.80 a year.",
};

function fakeProvider(text: string | (() => string), model = "gpt-test") {
  const calls: LlmCompleteRequest[] = [];
  const provider: LlmProvider = {
    id: "openai",
    model,
    async complete(req) {
      calls.push(req);
      return { text: typeof text === "function" ? text() : text, usage: { inputTokens: 1, outputTokens: 2 }, model, provider: "openai" };
    },
  };
  return { provider, calls };
}

describe("explain payload (data minimisation)", () => {
  it("sends only deterministic fields and scrubs account ids, ARNs, tags, raw evidence and ExternalIds", () => {
    const payload = buildExplainPayload(opportunity());
    const msg = buildExplainUserMessage(payload);
    for (const forbidden of [
      "123456789012",
      "arn:aws",
      "SightlineReadOnly",
      "ext-SECRET-9f8e",
      "prod-payments",
      "alice@example.com",
      "cc-42",
      "raw-do-not-send",
      "console.aws.amazon.com",
    ]) {
      assert.ok(!msg.includes(forbidden), `prompt must not contain ${forbidden}`);
    }
    assert.equal(payload.resource.id, "vol-0abc123def4567890");
    assert.equal(payload.economics.estimatedMonthlySaving, 52.4);
    assert.equal(payload.economics.currency, "GBP");
    assert.equal(payload.analysis.confidencePercent, 90);
    assert.match(payload.evidence[0], /status=available sizeGiB=500/);
  });

  it("reduces ARN-shaped resource ids to their last segment", () => {
    const p = buildExplainPayload(
      opportunity({ resource: { ...opportunity().resource, id: "arn:aws:elasticloadbalancing:eu-west-1:123456789012:loadbalancer/app/web/abc" } })
    );
    assert.ok(!p.resource.id.includes("arn:"));
    assert.ok(!p.resource.id.includes("123456789012"));
    assert.equal(scrubText("key AKIAABCDEFGHIJKLMNOP"), "key [aws-key]");
  });
});

describe("figure post-check", () => {
  const econ = opportunity().economics;

  it("passes figures that match the deterministic values (exact or whole-number)", () => {
    const { explanation, figureCheck } = checkExplanationFigures(
      { ...goodExplanation, whyWaste: "Roughly £52 a month, GBP 628.80 a year, of a £52.40 monthly cost." },
      econ
    );
    assert.equal(figureCheck.status, "passed");
    assert.equal(figureCheck.removed.length, 0);
    assert.ok(explanation.summary.includes("£52.40"));
    assert.ok(figureCheck.matched.includes("£628.80") || figureCheck.matched.some((m) => m.includes("628.80")));
  });

  it("strips and flags invented savings", () => {
    const { explanation, figureCheck } = checkExplanationFigures(
      {
        ...goodExplanation,
        summary: "Deleting this saves £1,200/month.",
        risks: ["Could also save 75 GBP on snapshots."],
        nextAction: "Delete it to save £52.41 monthly.",
      },
      econ
    );
    assert.equal(figureCheck.status, "stripped");
    assert.equal(figureCheck.removed.length, 3);
    assert.ok(!explanation.summary.includes("1,200"));
    assert.ok(explanation.summary.includes(REMOVED_FIGURE));
    assert.ok(!explanation.risks[0].includes("75 GBP"));
    assert.ok(!explanation.nextAction.includes("52.41"));
    assert.deepEqual(
      figureCheck.removed.map((r) => r.field),
      ["summary", "risks[0]", "nextAction"]
    );
  });

  it("flags currency mismatches even when the number matches", () => {
    const { figureCheck, explanation } = checkExplanationFigures(
      { ...goodExplanation, summary: "Costs $52.40 per month.", whyWaste: "About 52.40 dollars." },
      econ
    );
    assert.equal(figureCheck.status, "stripped");
    assert.ok(figureCheck.removed.every((r) => r.reason === "currency-mismatch"));
    assert.ok(!explanation.summary.includes("$52.40"));
  });

  it("handles k-suffixed amounts", () => {
    const { figureCheck } = checkExplanationFigures({ ...goodExplanation, summary: "Saves £5k a year." }, econ);
    assert.equal(figureCheck.status, "stripped");
  });
});

describe("parseExplanation", () => {
  it("accepts fenced JSON and snake_case keys", () => {
    const e = parseExplanation(
      '```json\n{"summary":"s","why_waste":"w","risks":"r","verification_steps":["v"],"next_action":"n"}\n```'
    );
    assert.deepEqual(e, { summary: "s", whyWaste: "w", risks: ["r"], verificationSteps: ["v"], nextAction: "n" });
  });

  it("rejects non-JSON or incomplete output with invalid_response", () => {
    assert.throws(() => parseExplanation("Sure! Here is an explanation."), { code: "invalid_response" });
    assert.throws(() => parseExplanation('{"summary":"only"}'), { code: "invalid_response" });
  });
});

describe("explainOpportunity", () => {
  it("throws LlmDisabledError when provider is none (null)", async () => {
    await assert.rejects(explainOpportunity(opportunity(), { provider: null }), LlmDisabledError);
  });

  it("asks for JSON with the deterministic payload and returns deterministic figures", async () => {
    const { provider, calls } = fakeProvider(JSON.stringify(goodExplanation));
    const res = await explainOpportunity(opportunity(), { provider, cache: createMemoryExplanationCache() });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].responseFormat, "json");
    assert.match(calls[0].system ?? "", /never calculate/);
    assert.ok(calls[0].messages[0].content.includes('"estimatedMonthlySaving": 52.4'));
    assert.equal(res.figureCheck.status, "passed");
    assert.equal(res.deterministic.estimatedMonthlySaving, 52.4);
    assert.equal(res.deterministic.currency, "GBP");
    assert.equal(res.cached, false);
  });

  it("strips invented figures from model output end-to-end", async () => {
    const { provider } = fakeProvider(JSON.stringify({ ...goodExplanation, summary: "You will save £9,999 every month!" }));
    const res = await explainOpportunity(opportunity(), { provider, cache: createMemoryExplanationCache() });
    assert.equal(res.figureCheck.status, "stripped");
    assert.ok(!res.explanation.summary.includes("9,999"));
    assert.equal(res.deterministic.estimatedMonthlySaving, 52.4, "numbers come from Sightline, not the model");
  });

  it("caches per opportunity id + model and invalidates when the facts change", async () => {
    const cache = createMemoryExplanationCache();
    const a = fakeProvider(JSON.stringify(goodExplanation), "model-a");
    await explainOpportunity(opportunity(), { provider: a.provider, cache });
    const hit = await explainOpportunity(opportunity(), { provider: a.provider, cache });
    assert.equal(hit.cached, true);
    assert.equal(a.calls.length, 1);

    const b = fakeProvider(JSON.stringify(goodExplanation), "model-b");
    await explainOpportunity(opportunity(), { provider: b.provider, cache });
    assert.equal(b.calls.length, 1, "different model → new explanation");

    const changed = opportunity({ economics: { ...opportunity().economics, estimatedMonthlySaving: 40, estimatedAnnualSaving: 480 } });
    await explainOpportunity(changed, { provider: a.provider, cache });
    assert.equal(a.calls.length, 2, "changed economics → new explanation");

    await explainOpportunity(opportunity(), { provider: a.provider, cache, force: true });
    assert.equal(a.calls.length, 3, "force bypasses cache");
    assert.equal(cache.size(), 3);
  });

  it("surfaces invalid model output as LlmError and does not cache it", async () => {
    const cache = createMemoryExplanationCache();
    const { provider } = fakeProvider("I cannot answer that.");
    await assert.rejects(explainOpportunity(opportunity(), { provider, cache }), (e: unknown) => {
      assert.ok(e instanceof LlmError);
      assert.equal(e.code, "invalid_response");
      return true;
    });
    assert.equal(cache.size(), 0);
  });
});

describe("opportunity registry", () => {
  it("remembers scan opportunities and validates request-body opportunities", () => {
    const o = opportunity({ id: "registry-test-1" });
    rememberOpportunities([o]);
    assert.equal(getRememberedOpportunity("registry-test-1")?.economics.estimatedMonthlySaving, 52.4);
    assert.equal(isCostOpportunityLike(o), true);
    assert.equal(isCostOpportunityLike({ id: "x" }), false);
    assert.equal(
      isCostOpportunityLike({ ...o, economics: { ...o.economics, estimatedMonthlySaving: "lots" } }),
      false
    );
  });
});
