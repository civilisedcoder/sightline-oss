/**
 * Guided setup state, one independent record per module (AWS, LLM), with pure
 * step validation and patching shared by the UI, the API and the demo.
 *
 * Persisted per tenant + module via the ScanStore (`.data/setup-<module>.json`
 * or the Postgres `setup_state` table keyed by (tenant_id, module_id)). Never
 * holds plaintext secrets: generated ExternalIds are SecretBox-sealed
 * (`externalIdEnc`) and only ever returned masked.
 *
 * Each module is enabled on its own: the LLM guide never requires the AWS
 * module, and the AWS guide never touches LLM state.
 */

import { validateCurConfig, type CurConfig } from "@/lib/cost-data/config";
import { validateNetworkFlowConfig } from "@/lib/network-flow/config";
import type { NetworkFlowConfig } from "@/lib/network-flow/types";
import type { SightlineBudget } from "@/lib/budgets/budgets";
// Same rule as scan-engine/regions (kept local so this module stays client-safe).
const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;
export const isValidRegionName = (r: string) => REGION_RE.test(r);

export const SETUP_REGIONS = ["us-east-1", "us-east-2", "us-west-2", "eu-west-1", "eu-west-2", "eu-central-1", "ap-southeast-1", "ap-southeast-2", "ap-northeast-1"] as const;
/** Regions where Bedrock inference profiles are commonly used. */
export const BEDROCK_REGIONS = ["us-east-1", "us-west-2", "eu-west-1", "eu-central-1", "eu-west-3", "ap-southeast-2", "ap-northeast-1"] as const;

export const SETUP_MODULE_IDS = ["aws", "llm"] as const;
export type SetupModuleId = (typeof SETUP_MODULE_IDS)[number];
export const isSetupModuleId = (v: unknown): v is SetupModuleId => v === "aws" || v === "llm";

export type DeploymentMode = "in-account" | "saas";
export type ProbeStatus = "pass" | "fail" | "skipped";

export interface ProbeResult {
  id: string;
  label: string;
  actions: string[];
  status: ProbeStatus;
  detail?: string;
  hint?: string;
  required: boolean;
}

export class SetupPatchError extends Error {}

const ROLE_ARN_RE = /^arn:aws(?:-[a-z]+)*:iam::\d{12}:role\/[\w+=,.@\/-]{1,512}$/;
export const isValidRoleArn = (v: string) => ROLE_ARN_RE.test(v.trim());
const ACCOUNT_RE = /^\d{12}$/;
const OU_RE = /^(ou-[0-9a-z]{4,32}-[0-9a-z]{8,32}|r-[0-9a-z]{4,32})$/;
const ROLE_NAME_RE = /^[\w+=,.@-]{1,64}$/;
const TAG_KEY_RE = /^[\w .:/=+@-]{1,128}$/;
export const isValidAccountId = (v: string) => ACCOUNT_RE.test(v);
export const isValidOuId = (v: string) => OU_RE.test(v);

export interface StepValidation {
  ok: boolean;
  errors: Record<string, string>;
}

export interface ChecklistItem {
  id: string;
  label: string;
  done: boolean;
  module: SetupModuleId;
  href: string;
  optional?: boolean;
}

const requiredFailing = (p?: ProbeResult[]) => Boolean(p?.some((x) => x.required && x.status === "fail"));
const result = (errors: Record<string, string>): StepValidation => ({ ok: Object.keys(errors).length === 0, errors });

/* ───────────────────────────── AWS module ───────────────────────────── */

export const AWS_SETUP_STEPS = ["role", "scope", "test", "scan"] as const;
export type AwsSetupStep = (typeof AWS_SETUP_STEPS)[number];

export interface AwsOrgFilters {
  /** Role assumed in each member account. */
  memberRoleName: string;
  /** Only these accounts (empty = all). */
  include: string[];
  exclude: string[];
  /** OU / root ids; nested OUs included. */
  ouIds: string[];
}

export interface AwsSetupState {
  version: 2;
  module: "aws";
  enabled: boolean;
  step: AwsSetupStep;
  mode?: DeploymentMode;
  roleArn?: string;
  /** SecretBox-sealed ExternalId; never returned. */
  externalIdEnc?: string;
  externalIdMasked?: string;
  regions: string[];
  scope: "account" | "organization";
  org: AwsOrgFilters;
  accountId?: string;
  connectionId?: string;
  testedAt?: string;
  probes?: ProbeResult[];
  costExplorerEnabled?: boolean;
  /** Optional CUR 2.0 (Data Exports → S3 → Glue → Athena) location, all in the customer account. */
  cur?: CurConfig;
  curTestedAt?: string;
  curTestOk?: boolean;
  curTestMessage?: string;
  /** Optional VPC Flow Logs location for network flow cost (Athena table, log groups or S3), in the customer account. */
  networkFlow?: NetworkFlowConfig;
  /** Sightline-native budgets (managed on /aws/budgets, not by the guide patch). */
  budgets?: SightlineBudget[];
  firstScanRunId?: string;
  dismissed: boolean;
  completedAt?: string;
  updatedAt: string;
}

/* ───────────────────────────── LLM module ───────────────────────────── */

export const LLM_SETUP_STEPS = ["source", "connect", "attribution", "preferences", "scan"] as const;
export type LlmSetupStep = (typeof LLM_SETUP_STEPS)[number];

export type LlmSpendSourceId = "bedrock" | "openai" | "anthropic" | "openrouter" | "litellm" | "kong" | "cursor" | "fireworks" | "baseten" | "elevenlabs" | "cloudflare";
export const LLM_SPEND_SOURCES: { id: LlmSpendSourceId; name: string; status: "active" | "coming-soon"; help: string }[] = [
  { id: "bedrock", name: "Amazon Bedrock", status: "active", help: "Spend from Cost Explorer, token volume from CloudWatch, attribution from inference-profile tags. Read-only role." },
  { id: "openai", name: "OpenAI", status: "coming-soon", help: "Usage and costs API with a read-only Admin key. Connect it in LLM → Providers; this wizard sets up Bedrock." },
  { id: "anthropic", name: "Anthropic", status: "coming-soon", help: "Usage and cost report API with an Admin key. Connect it in LLM → Providers." },
  { id: "openrouter", name: "OpenRouter", status: "coming-soon", help: "Activity and per-key spend with a provisioning key. Connect it in LLM → Providers." },
  { id: "litellm", name: "LiteLLM proxy", status: "coming-soon", help: "Spend logs from your LiteLLM proxy with a viewer key. Connect it in LLM → Providers." },
  { id: "kong", name: "Kong AI Gateway", status: "coming-soon", help: "Per-request tokens and cost from Kong's http-log plugin, by consumer, service and route. Create a Kong connection in LLM → Providers." },
  { id: "cloudflare", name: "Cloudflare AI Gateway", status: "coming-soon", help: "Estimated cost and tokens per gateway, provider and model from AI Gateway analytics, with custom metadata as developer, team and app. Account id plus a token with Account Analytics Read only. Connect it in LLM → Providers." },
  { id: "cursor", name: "Cursor", status: "coming-soon", help: "Per-developer Cursor spend with an Admin API key. Connect it in LLM → Providers." },
  { id: "fireworks", name: "Fireworks AI", status: "coming-soon", help: "Rated serverless, dedicated and training spend with your account id and an admin API key. Connect it in LLM → Providers." },
  { id: "baseten", name: "Baseten", status: "coming-soon", help: "Dedicated deployments, Model APIs and training spend from the billing usage summary. Connect it in LLM → Providers." },
  { id: "elevenlabs", name: "ElevenLabs", status: "coming-soon", help: "Credit usage by model and product with a Workspace Analytics key. Connect it in LLM → Providers." },
];

/** "dedicated": a Bedrock-only role for the LLM module. "reuse-aws": the AWS module's tested role. */
export type BedrockRoleMode = "dedicated" | "reuse-aws";

export interface LlmSetupState {
  version: 2;
  module: "llm";
  enabled: boolean;
  step: LlmSetupStep;
  source?: LlmSpendSourceId;
  bedrock: {
    roleMode: BedrockRoleMode;
    roleArn?: string;
    externalIdEnc?: string;
    externalIdMasked?: string;
    region: string;
    accountId?: string;
    probes?: ProbeResult[];
    verifiedAt?: string;
  };
  attribution: { tagKeys: string[]; acknowledged: boolean };
  preferences: {
    /** Monthly LLM budget in the display currency (optional). */
    monthlyBudget?: number;
    /** Warn when the forecast passes this % of the budget. */
    alertPct: number;
    forecastHorizonMonths: 1 | 3 | 6 | 12;
  };
  explainerConfigured?: boolean;
  firstScanRunId?: string;
  dismissed: boolean;
  completedAt?: string;
  updatedAt: string;
}

export type ModuleSetupState = AwsSetupState | LlmSetupState;
export type SetupStateFor<M extends SetupModuleId> = M extends "aws" ? AwsSetupState : LlmSetupState;

/** What the client sees: sealed values replaced by flags. */
export type AwsSetupPublic = Omit<AwsSetupState, "externalIdEnc"> & { hasExternalId: boolean };
export type LlmSetupPublic = Omit<LlmSetupState, "bedrock"> & { bedrock: Omit<LlmSetupState["bedrock"], "externalIdEnc"> & { hasExternalId: boolean } };
export type SetupPublicFor<M extends SetupModuleId> = M extends "aws" ? AwsSetupPublic : LlmSetupPublic;

export function initialAwsSetup(now = new Date().toISOString()): AwsSetupState {
  return {
    version: 2,
    module: "aws",
    enabled: false,
    step: "role",
    regions: ["us-east-1"],
    scope: "account",
    org: { memberRoleName: "SightlineReadOnly", include: [], exclude: [], ouIds: [] },
    dismissed: false,
    updatedAt: now,
  };
}

export function initialLlmSetup(now = new Date().toISOString()): LlmSetupState {
  return {
    version: 2,
    module: "llm",
    enabled: false,
    step: "source",
    bedrock: { roleMode: "dedicated", region: "us-east-1" },
    attribution: { tagKeys: ["app", "team"], acknowledged: false },
    preferences: { alertPct: 80, forecastHorizonMonths: 3 },
    dismissed: false,
    updatedAt: now,
  };
}

export function initialSetupFor<M extends SetupModuleId>(m: M, now?: string): SetupStateFor<M> {
  return (m === "aws" ? initialAwsSetup(now) : initialLlmSetup(now)) as SetupStateFor<M>;
}

export function toPublicAws(s: AwsSetupState): AwsSetupPublic {
  const { externalIdEnc, ...rest } = s;
  return { ...rest, hasExternalId: Boolean(externalIdEnc) };
}
export function toPublicLlm(s: LlmSetupState): LlmSetupPublic {
  const { externalIdEnc, ...bedrock } = s.bedrock;
  return { ...s, bedrock: { ...bedrock, hasExternalId: Boolean(externalIdEnc) } };
}
export function toPublicSetup<M extends SetupModuleId>(s: SetupStateFor<M>): SetupPublicFor<M> {
  return (s.module === "aws" ? toPublicAws(s as AwsSetupState) : toPublicLlm(s as LlmSetupState)) as SetupPublicFor<M>;
}

/* ─────────────────────────── AWS validation ─────────────────────────── */

export function validateAwsStep(step: AwsSetupStep, s: AwsSetupState | AwsSetupPublic): StepValidation {
  const e: Record<string, string> = {};
  const hasId = "hasExternalId" in s ? s.hasExternalId : Boolean(s.externalIdEnc);
  if (step === "role") {
    if (!s.mode) e.mode = "Choose how Sightline runs: in your account or as SaaS.";
    if (!hasId) e.externalId = "Generate an External ID for the role's trust policy.";
    if (!s.roleArn || !isValidRoleArn(s.roleArn)) e.roleArn = "Paste the role ARN, e.g. arn:aws:iam::123456789012:role/SightlineReadOnly.";
  }
  if (step === "scope") {
    if (s.regions.length === 0) e.regions = "Pick at least one region.";
    else if (s.regions.some((r) => !isValidRegionName(r))) e.regions = "One or more regions are not valid AWS region names.";
    if (s.scope === "organization") {
      if (!ROLE_NAME_RE.test(s.org.memberRoleName)) e.memberRoleName = "Member role name must be a valid IAM role name.";
      if (s.org.include.some((a) => s.org.exclude.includes(a))) e.filters = "An account can't be both included and excluded.";
    }
  }
  if (step === "test") {
    if (!s.testedAt || !s.connectionId) e.test = "Run the permission test and fix any failing required permission.";
    else if (requiredFailing(s.probes)) e.test = "A required permission is failing. Fix it and test again.";
  }
  if (step === "scan") {
    for (const prev of AWS_SETUP_STEPS.slice(0, 3)) {
      const v = validateAwsStep(prev, s);
      if (!v.ok) e[prev] = Object.values(v.errors)[0]!;
    }
  }
  return result(e);
}

export interface AwsSetupPatch {
  enabled?: boolean;
  step?: AwsSetupStep;
  mode?: DeploymentMode;
  roleArn?: string;
  regions?: string[];
  scope?: "account" | "organization";
  org?: Partial<AwsOrgFilters>;
  /** CUR location from the CUR stack outputs; null clears it. */
  cur?: Partial<CurConfig> | null;
  /** Flow log source for network flow cost; null clears it. */
  networkFlow?: Record<string, unknown> | null;
  dismissed?: boolean;
}

function cleanList(raw: unknown, field: string, ok: (v: string) => boolean, max = 200): string[] {
  if (!Array.isArray(raw) || raw.length > max || raw.some((v) => typeof v !== "string" || !ok(v.trim())))
    throw new SetupPatchError(`${field} has an invalid value`);
  return [...new Set(raw.map((v: string) => v.trim()))];
}

function clearAwsTest(s: AwsSetupState) {
  delete s.testedAt;
  delete s.connectionId;
  delete s.probes;
  delete s.costExplorerEnabled;
  delete s.accountId;
}

/** Shape-check and apply a client patch to the AWS guide. Can't skip ahead. */
export function applyAwsPatch(s: AwsSetupState, raw: unknown, now = new Date().toISOString()): AwsSetupState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SetupPatchError("Body must be a JSON object");
  const p = raw as AwsSetupPatch;
  const next: AwsSetupState = { ...s, org: { ...s.org }, updatedAt: now };
  if (p.enabled !== undefined) next.enabled = Boolean(p.enabled);
  if (p.mode !== undefined) {
    if (p.mode !== "in-account" && p.mode !== "saas") throw new SetupPatchError("mode must be 'in-account' or 'saas'");
    next.mode = p.mode;
  }
  if (p.roleArn !== undefined) {
    if (typeof p.roleArn !== "string" || p.roleArn.length > 600) throw new SetupPatchError("roleArn must be a string");
    const v = p.roleArn.trim();
    if (v !== s.roleArn) {
      next.roleArn = v;
      clearAwsTest(next); // a different role invalidates the previous test
    }
  }
  if (p.regions !== undefined) next.regions = cleanList(p.regions, "regions", isValidRegionName, 40);
  if (p.scope !== undefined) {
    if (p.scope !== "account" && p.scope !== "organization") throw new SetupPatchError("scope must be 'account' or 'organization'");
    if (p.scope !== s.scope) clearAwsTest(next); // org needs the Organizations probe
    next.scope = p.scope;
  }
  if (p.org !== undefined) {
    if (!p.org || typeof p.org !== "object") throw new SetupPatchError("org must be an object");
    if (p.org.memberRoleName !== undefined) {
      if (typeof p.org.memberRoleName !== "string" || !ROLE_NAME_RE.test(p.org.memberRoleName.trim())) throw new SetupPatchError("org.memberRoleName must be an IAM role name");
      next.org.memberRoleName = p.org.memberRoleName.trim();
    }
    if (p.org.include !== undefined) next.org.include = cleanList(p.org.include, "org.include", isValidAccountId, 1000);
    if (p.org.exclude !== undefined) next.org.exclude = cleanList(p.org.exclude, "org.exclude", isValidAccountId, 1000);
    if (p.org.ouIds !== undefined) next.org.ouIds = cleanList(p.org.ouIds, "org.ouIds", isValidOuId, 200);
  }
  if (p.cur !== undefined) {
    if (p.cur === null) {
      delete next.cur;
    } else {
      const v = validateCurConfig(p.cur);
      if (!v.ok) throw new SetupPatchError(v.error);
      next.cur = v.config;
    }
    delete next.curTestedAt;
    delete next.curTestOk;
    delete next.curTestMessage;
  }
  if (p.networkFlow !== undefined) {
    if (p.networkFlow === null) delete next.networkFlow;
    else {
      const v = validateNetworkFlowConfig(p.networkFlow);
      if (!v.ok) throw new SetupPatchError(v.error);
      next.networkFlow = v.config;
    }
  }
  if (p.dismissed !== undefined) next.dismissed = Boolean(p.dismissed);
  if (p.step !== undefined) {
    if (!AWS_SETUP_STEPS.includes(p.step)) throw new SetupPatchError("Unknown step");
    for (const prev of AWS_SETUP_STEPS.slice(0, AWS_SETUP_STEPS.indexOf(p.step))) {
      const v = validateAwsStep(prev, next);
      if (!v.ok) throw new SetupPatchError(`Finish the ${prev} step first: ${Object.values(v.errors)[0]}`);
    }
    next.step = p.step;
  }
  return next;
}

/* ─────────────────────────── LLM validation ─────────────────────────── */

export function validateLlmStep(step: LlmSetupStep, s: LlmSetupState | LlmSetupPublic, ctx: { awsReady?: boolean } = {}): StepValidation {
  const e: Record<string, string> = {};
  const b = s.bedrock;
  const hasId = "hasExternalId" in b ? b.hasExternalId : Boolean(b.externalIdEnc);
  if (step === "source") {
    if (!s.source) e.source = "Choose where your LLM spend comes from.";
    else if (LLM_SPEND_SOURCES.find((x) => x.id === s.source)?.status !== "active") e.source = "This wizard sets up Amazon Bedrock. Connect that source in LLM → Providers instead.";
  }
  if (step === "connect") {
    if (b.roleMode === "reuse-aws") {
      if (ctx.awsReady === false) e.role = "The AWS module isn't connected yet. Use a dedicated Bedrock role instead.";
    } else {
      if (!hasId) e.externalId = "Generate an External ID for the Bedrock role's trust policy.";
      if (!b.roleArn || !isValidRoleArn(b.roleArn)) e.roleArn = "Paste the Bedrock role ARN, e.g. arn:aws:iam::123456789012:role/SightlineBedrockReadOnly.";
    }
    if (!isValidRegionName(b.region)) e.region = "Pick the Bedrock region.";
    if (!b.verifiedAt) e.test = "Run the Bedrock permission test.";
    else if (requiredFailing(b.probes)) e.test = "A required Bedrock permission is failing. Fix it and test again.";
  }
  if (step === "attribution") {
    if (s.attribution.tagKeys.length === 0 && !s.attribution.acknowledged) e.tags = "Add at least one tag key, or confirm you'll attribute later.";
  }
  if (step === "preferences") {
    const pr = s.preferences;
    if (pr.monthlyBudget !== undefined && !(pr.monthlyBudget > 0)) e.budget = "Budget must be a positive number (or leave it empty).";
    if (!(pr.alertPct >= 10 && pr.alertPct <= 200)) e.alertPct = "Alert threshold must be between 10% and 200%.";
  }
  if (step === "scan") {
    for (const prev of LLM_SETUP_STEPS.slice(0, 4)) {
      const v = validateLlmStep(prev, s, ctx);
      if (!v.ok) e[prev] = Object.values(v.errors)[0]!;
    }
  }
  return result(e);
}

export interface LlmSetupPatch {
  enabled?: boolean;
  step?: LlmSetupStep;
  source?: LlmSpendSourceId;
  bedrock?: { roleMode?: BedrockRoleMode; roleArn?: string; region?: string };
  attribution?: { tagKeys?: string[]; acknowledged?: boolean };
  preferences?: { monthlyBudget?: number | null; alertPct?: number; forecastHorizonMonths?: number };
  dismissed?: boolean;
}

function clearBedrockTest(s: LlmSetupState) {
  delete s.bedrock.verifiedAt;
  delete s.bedrock.probes;
  delete s.bedrock.accountId;
}

export function applyLlmPatch(s: LlmSetupState, raw: unknown, ctx: { awsReady?: boolean } = {}, now = new Date().toISOString()): LlmSetupState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SetupPatchError("Body must be a JSON object");
  const p = raw as LlmSetupPatch;
  const next: LlmSetupState = {
    ...s,
    bedrock: { ...s.bedrock },
    attribution: { ...s.attribution },
    preferences: { ...s.preferences },
    updatedAt: now,
  };
  if (p.enabled !== undefined) next.enabled = Boolean(p.enabled);
  if (p.source !== undefined) {
    if (!LLM_SPEND_SOURCES.some((x) => x.id === p.source)) throw new SetupPatchError("Unknown spend source");
    if (LLM_SPEND_SOURCES.find((x) => x.id === p.source)!.status !== "active") throw new SetupPatchError("This wizard sets up Amazon Bedrock; connect that source in LLM → Providers");
    next.source = p.source;
  }
  if (p.bedrock !== undefined) {
    const b = p.bedrock;
    if (!b || typeof b !== "object") throw new SetupPatchError("bedrock must be an object");
    if (b.roleMode !== undefined) {
      if (b.roleMode !== "dedicated" && b.roleMode !== "reuse-aws") throw new SetupPatchError("bedrock.roleMode must be 'dedicated' or 'reuse-aws'");
      if (b.roleMode === "reuse-aws" && ctx.awsReady === false) throw new SetupPatchError("Set up the AWS module first, or use a dedicated Bedrock role.");
      if (b.roleMode !== s.bedrock.roleMode) clearBedrockTest(next);
      next.bedrock.roleMode = b.roleMode;
    }
    if (b.roleArn !== undefined) {
      if (typeof b.roleArn !== "string" || b.roleArn.length > 600) throw new SetupPatchError("bedrock.roleArn must be a string");
      const v = b.roleArn.trim();
      if (v !== s.bedrock.roleArn) {
        next.bedrock.roleArn = v;
        clearBedrockTest(next);
      }
    }
    if (b.region !== undefined) {
      if (typeof b.region !== "string" || !isValidRegionName(b.region)) throw new SetupPatchError("bedrock.region must be an AWS region");
      if (b.region !== s.bedrock.region) clearBedrockTest(next);
      next.bedrock.region = b.region;
    }
  }
  if (p.attribution !== undefined) {
    if (!p.attribution || typeof p.attribution !== "object") throw new SetupPatchError("attribution must be an object");
    if (p.attribution.tagKeys !== undefined) next.attribution.tagKeys = cleanList(p.attribution.tagKeys, "attribution.tagKeys", (v) => TAG_KEY_RE.test(v), 20);
    if (p.attribution.acknowledged !== undefined) next.attribution.acknowledged = Boolean(p.attribution.acknowledged);
  }
  if (p.preferences !== undefined) {
    const pr = p.preferences;
    if (!pr || typeof pr !== "object") throw new SetupPatchError("preferences must be an object");
    if (pr.monthlyBudget !== undefined) {
      if (pr.monthlyBudget === null) delete next.preferences.monthlyBudget;
      else if (typeof pr.monthlyBudget !== "number" || !Number.isFinite(pr.monthlyBudget) || pr.monthlyBudget <= 0 || pr.monthlyBudget > 1e9)
        throw new SetupPatchError("preferences.monthlyBudget must be a positive number");
      else next.preferences.monthlyBudget = Math.round(pr.monthlyBudget * 100) / 100;
    }
    if (pr.alertPct !== undefined) {
      if (typeof pr.alertPct !== "number" || !Number.isInteger(pr.alertPct) || pr.alertPct < 10 || pr.alertPct > 200) throw new SetupPatchError("preferences.alertPct must be 10–200");
      next.preferences.alertPct = pr.alertPct;
    }
    if (pr.forecastHorizonMonths !== undefined) {
      if (![1, 3, 6, 12].includes(pr.forecastHorizonMonths)) throw new SetupPatchError("preferences.forecastHorizonMonths must be 1, 3, 6 or 12");
      next.preferences.forecastHorizonMonths = pr.forecastHorizonMonths as 1 | 3 | 6 | 12;
    }
  }
  if (p.dismissed !== undefined) next.dismissed = Boolean(p.dismissed);
  if (p.step !== undefined) {
    if (!LLM_SETUP_STEPS.includes(p.step)) throw new SetupPatchError("Unknown step");
    for (const prev of LLM_SETUP_STEPS.slice(0, LLM_SETUP_STEPS.indexOf(p.step))) {
      const v = validateLlmStep(prev, next, ctx);
      if (!v.ok) throw new SetupPatchError(`Finish the ${prev} step first: ${Object.values(v.errors)[0]}`);
    }
    next.step = p.step;
  }
  return next;
}

/** Is the AWS module's role tested and usable (for the LLM "reuse" option)? */
export function awsSetupReady(s: AwsSetupState | AwsSetupPublic | undefined): boolean {
  return Boolean(s?.enabled && s.connectionId && s.testedAt && !requiredFailing(s.probes));
}

/* ───────────────────────────── Checklists ───────────────────────────── */

export function awsChecklist(s: AwsSetupState | AwsSetupPublic, opts: { hasScan: boolean }): ChecklistItem[] {
  const href = "/aws/setup";
  const probesOk = Boolean(s.probes?.length) && !requiredFailing(s.probes);
  return [
    { id: "aws-role", label: "Read-only role created (External ID + role ARN)", done: Boolean(s.roleArn && ("hasExternalId" in s ? s.hasExternalId : s.externalIdEnc)), module: "aws", href },
    { id: "aws-scope", label: `Scope: ${s.scope === "organization" ? "organisation" : "single account"}, ${s.regions.length} region${s.regions.length === 1 ? "" : "s"}`, done: s.step !== "role" && s.regions.length > 0, module: "aws", href },
    { id: "aws-permissions", label: "All required permissions pass", done: probesOk && Boolean(s.connectionId), module: "aws", href },
    { id: "aws-ce", label: "Cost Explorer enabled", done: s.costExplorerEnabled === true, module: "aws", href, optional: true },
    { id: "aws-cur", label: "CUR 2.0 billing data connected (Athena)", done: Boolean(s.cur && s.curTestOk), module: "aws", href, optional: true },
    { id: "aws-scan", label: "First AWS scan", done: opts.hasScan || Boolean(s.firstScanRunId), module: "aws", href },
  ];
}

export function llmChecklist(s: LlmSetupState | LlmSetupPublic, opts: { hasScan: boolean }): ChecklistItem[] {
  const href = "/llm/setup";
  return [
    { id: "llm-source", label: s.source ? `Spend source: ${LLM_SPEND_SOURCES.find((x) => x.id === s.source)?.name}` : "Choose a spend source", done: Boolean(s.source), module: "llm", href },
    { id: "llm-bedrock", label: `Bedrock read access verified (${s.bedrock.roleMode === "reuse-aws" ? "AWS module role" : "dedicated role"})`, done: Boolean(s.bedrock.verifiedAt) && !requiredFailing(s.bedrock.probes), module: "llm", href },
    { id: "llm-tags", label: "Attribution tags chosen and activated", done: s.attribution.acknowledged, module: "llm", href },
    { id: "llm-budget", label: "Budget and forecast preferences", done: s.preferences.monthlyBudget !== undefined, module: "llm", href, optional: true },
    { id: "llm-explainer", label: "AI explainer key", done: Boolean(s.explainerConfigured), module: "llm", href: "/llm/settings", optional: true },
    { id: "llm-scan", label: "First LLM scan", done: opts.hasScan || Boolean(s.firstScanRunId), module: "llm", href },
  ];
}
