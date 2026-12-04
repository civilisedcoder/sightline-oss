"use client";

import { AWS_PERMISSION_CATALOGUE, BEDROCK_PERMISSION_CATALOGUE, type ProbeDef } from "@/lib/setup/probes";
import {
  applyAwsPatch,
  applyLlmPatch,
  awsChecklist,
  initialAwsSetup,
  initialLlmSetup,
  llmChecklist,
  toPublicAws,
  toPublicLlm,
  validateAwsStep,
  type AwsSetupState,
  type LlmSetupState,
  type ProbeResult,
} from "@/lib/setup/state";
import type { AwsSetupApi, AwsSetupStatus, LlmSetupApi, LlmSetupStatus } from "./types";

const FAKE_ACCOUNT = "123456789012";
const SCANNER = "arn:aws:iam::111122223333:role/SightlineScanner";
const wait = (ms = 450) => new Promise((r) => setTimeout(r, ms));
const masked = (id: string) => `****${id.slice(-4)}`;

function fakeProbes(cat: Omit<ProbeDef, "run">[], opts: { org?: boolean; failId?: string }): ProbeResult[] {
  return cat.map((p) => ({
    id: p.id,
    label: p.label,
    actions: p.actions,
    required: p.required,
    status: p.orgOnly && !opts.org ? "skipped" : p.id === opts.failId ? "fail" : "pass",
    ...(p.id === opts.failId ? { detail: "Cost Explorer is not enabled for this account yet (sample)." } : {}),
  }));
}

/** AWS guide on fake data: same validation rules, no network calls. */
export function createDemoAwsSetupApi(): AwsSetupApi {
  let state: AwsSetupState = { ...initialAwsSetup(), regions: ["us-east-1", "us-west-2"] };
  let scanned = false;
  const status = (): AwsSetupStatus => ({
    module: "aws",
    scannerPrincipal: { source: "env", kind: "role", configured: true },
    suggestedMode: null,
    appRegion: "us-east-1",
    state: toPublicAws(state),
    hasScan: scanned,
    checklist: awsChecklist(state, { hasScan: scanned }),
    validation: { role: validateAwsStep("role", state), scope: validateAwsStep("scope", state), test: validateAwsStep("test", state) },
    role: {
      scannerPrincipalArn: SCANNER,
      templatePath: "deploy/customer-role/sightline-read-only-role.yaml",
      templateConfigured: false,
      quickCreateUrl: null,
      terraform: '# Demo: the real snippet is generated for your scanner principal.\nresource "aws_iam_role" "sightline_read_only" { ... }',
    },
  });
  return {
    status: async () => status(),
    patch: async (p) => {
      state = applyAwsPatch(state, p);
      return status();
    },
    issueExternalId: async () => {
      await wait(200);
      const id = "sl-demo0000000000000000000000a75c";
      state = { ...state, enabled: true, externalIdEnc: "demo", externalIdMasked: masked(id) };
      return { externalId: id, masked: masked(id), quickCreateUrl: null };
    },
    test: async () => {
      await wait();
      const probes = fakeProbes(AWS_PERMISSION_CATALOGUE, { org: state.scope === "organization", failId: "ce" });
      state = { ...state, probes, accountId: FAKE_ACCOUNT, testedAt: new Date().toISOString(), connectionId: "conn-demo", costExplorerEnabled: false };
      return { ok: true, accountId: FAKE_ACCOUNT, probes, costExplorerEnabled: false };
    },
    scan: async () => {
      await wait(2400);
      scanned = true;
      state = { ...state, completedAt: new Date().toISOString(), firstScanRunId: "demo-aws-run" };
      return { runId: "demo-aws-run" };
    },
  };
}

/** LLM guide on fake data, with the AWS module NOT set up (dedicated Bedrock role). */
export function createDemoLlmSetupApi(): LlmSetupApi {
  let state: LlmSetupState = initialLlmSetup();
  let scanned = false;
  let explainer = false;
  const status = (): LlmSetupStatus => {
    const view = { ...state, explainerConfigured: explainer };
    return {
      module: "llm",
      state: toPublicLlm(view),
      hasScan: scanned,
      awsReady: false,
      awsAccountId: undefined,
      checklist: llmChecklist(view, { hasScan: scanned }),
      role: {
        scannerPrincipalArn: SCANNER,
        templatePath: "deploy/llm-bedrock-role/sightline-bedrock-read-only-role.yaml",
        templateConfigured: false,
        quickCreateUrl: null,
        terraform: '# Demo: the real snippet is generated for your scanner principal.\nresource "aws_iam_role" "sightline_bedrock_read_only" { ... }',
        actions: ["sts:GetCallerIdentity", "bedrock:ListFoundationModels", "bedrock:ListInferenceProfiles", "bedrock:GetInferenceProfile", "bedrock:ListTagsForResource", "cloudwatch:ListMetrics", "cloudwatch:GetMetricData", "ce:GetCostAndUsage", "ce:GetDimensionValues"],
      },
    };
  };
  return {
    status: async () => status(),
    patch: async (p) => {
      state = applyLlmPatch(state, p, { awsReady: false });
      return status();
    },
    issueExternalId: async () => {
      await wait(200);
      const id = "sl-demo00000000000000000000000b3d";
      state = { ...state, enabled: true, bedrock: { ...state.bedrock, externalIdEnc: "demo", externalIdMasked: masked(id) } };
      return { externalId: id, masked: masked(id), quickCreateUrl: null };
    },
    test: async () => {
      await wait();
      const probes = fakeProbes(BEDROCK_PERMISSION_CATALOGUE, {});
      state = { ...state, bedrock: { ...state.bedrock, probes, accountId: FAKE_ACCOUNT, verifiedAt: new Date().toISOString() } };
      return { ok: true, accountId: FAKE_ACCOUNT, probes, costExplorerEnabled: true };
    },
    saveExplainer: async ({ apiKey }) => {
      await wait(200);
      explainer = true;
      return { masked: apiKey ? masked(apiKey) : undefined };
    },
    scan: async () => {
      await wait(2400);
      scanned = true;
      state = { ...state, completedAt: new Date().toISOString(), firstScanRunId: "demo-llm-run" };
      return { runId: "demo-llm-run" };
    },
  };
}
