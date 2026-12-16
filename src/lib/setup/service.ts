/**
 * Server-side guided setup, one independent guide per module:
 *  - AWS: sealed ExternalId, read-only role test (per permission), regions,
 *    org scope + filters, Cost Explorer check, first AWS-only scan.
 *  - LLM: spend source, a dedicated read-only Bedrock role (or reuse of the
 *    AWS module's tested role), attribution tags, budget/forecast preferences,
 *    optional explainer, first LLM-only scan. Never requires the AWS module.
 * AWS access is read-only (AssumeRole + List/Describe/Get probes).
 */
import { assumeCustomerRole, getScannerPrincipalArn, resolveScannerPrincipal, SCANNER_PRINCIPAL_PLACEHOLDER, suggestedDeploymentMode, detectEc2, appAwsRegion, saveConnection, type AssumeRoleResult } from "@/lib/connect";
import { getPublicLlmConfig } from "@/lib/llm/config";
import type { RunScanOptions } from "@/lib/scan-engine/runner";
import type { ScanResult } from "@/lib/scan-engine/types";
import { maskSecret, openSecret, sealSecret, canEncrypt } from "@/lib/security/secret-box";
import { executeAndStoreScan } from "@/lib/store/scan-service";
import type { ScanStore } from "@/lib/store/types";
import { awsProbeDefs, bedrockProbeDefs } from "./aws-probes";
import { runProbes, type ProbeDef } from "./probes";
import {
  generateExternalId,
  quickCreateUrl,
  terraformSnippet,
  llmTerraformSnippet,
  LLM_BEDROCK_ROLE_ACTIONS,
  LLM_ROLE_TEMPLATE_PATH,
  ROLE_TEMPLATE_PATH,
} from "./role-template";
import { prefilledTemplate, isValidTemplateUrl } from "./role-onboarding";
import { isValidLogBucket } from "./role-policies";
import { authorizeRequest } from "@/lib/auth";
import { audit, clientIp } from "@/lib/platform/audit";
import {
  applyAwsPatch,
  applyLlmPatch,
  awsChecklist,
  awsSetupReady,
  initialAwsSetup,
  initialLlmSetup,
  llmChecklist,
  toPublicAws,
  toPublicLlm,
  validateAwsStep,
  validateLlmStep,
  type AwsSetupState,
  type LlmSetupState,
  type SetupModuleId,
} from "./state";

const EXTERNAL_ID_PURPOSE = "setup-external-id";
const LLM_EXTERNAL_ID_PURPOSE = "setup-llm-external-id";

export class SetupError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export interface SetupDeps {
  assume: (input: { roleArn: string; externalId: string; region: string }) => Promise<AssumeRoleResult>;
  awsProbes: (creds: AssumeRoleResult["credentials"], region: string) => ProbeDef[];
  bedrockProbes: (creds: AssumeRoleResult["credentials"], region: string) => ProbeDef[];
  saveConnection: typeof saveConnection;
  explainerConfigured: () => Promise<boolean>;
  scan: (options: RunScanOptions, store: ScanStore) => Promise<ScanResult>;
}

export const defaultSetupDeps: SetupDeps = {
  assume: (i) => assumeCustomerRole(i),
  awsProbes: awsProbeDefs,
  bedrockProbes: bedrockProbeDefs,
  saveConnection,
  explainerConfigured: async () => (await getPublicLlmConfig()).enabled,
  scan: (options, store) => executeAndStoreScan(options, { store }),
};

/* ───────────────────────────── load / enable ───────────────────────────── */

export async function loadAwsSetup(store: ScanStore): Promise<AwsSetupState> {
  return (await store.getSetupState("aws")) ?? initialAwsSetup();
}
export async function loadLlmSetup(store: ScanStore): Promise<LlmSetupState> {
  return (await store.getSetupState("llm")) ?? initialLlmSetup();
}

/**
 * Is the module enabled? Stored flag when there is one; before any setup, a
 * legacy combined ("all") scan counts as both modules being in use.
 */
async function moduleEnabled(store: ScanStore, m: SetupModuleId): Promise<boolean> {
  const stored = await store.getSetupState(m);
  if (stored) return stored.enabled;
  const latest = await store.getLatestScan({ module: m }).catch(() => undefined);
  if (!latest || (latest.module ?? "all") !== "all") return false;
  return m === "aws" ? true : Boolean(latest.aiSpend);
}

async function hasModuleScan(store: ScanStore, m: SetupModuleId): Promise<boolean> {
  return Boolean(await store.getLatestScan({ module: m }).catch(() => undefined));
}

/* ───────────────────────────── status payloads ───────────────────────────── */

export async function awsSetupStatus(store: ScanStore) {
  const state = await loadAwsSetup(store);
  const [enabled, hasScan] = await Promise.all([moduleEnabled(store, "aws"), hasModuleScan(store, "aws")]);
  const view = { ...state, enabled };
  const principal = await resolveScannerPrincipal();
  const scanner = principal.arn ?? SCANNER_PRINCIPAL_PLACEHOLDER;
  const suggestedMode = state.mode ? null : suggestedDeploymentMode(principal, process.env, await detectEc2());
  return {
    module: "aws" as const,
    scannerPrincipal: { source: principal.source, kind: principal.kind, configured: Boolean(principal.arn) },
    suggestedMode,
    appRegion: appAwsRegion(),
    state: toPublicAws(view),
    hasScan,
    checklist: awsChecklist(view, { hasScan }),
    validation: { role: validateAwsStep("role", view), scope: validateAwsStep("scope", view), test: validateAwsStep("test", view) },
    role: {
      scannerPrincipalArn: scanner,
      templatePath: ROLE_TEMPLATE_PATH,
      templateConfigured: Boolean(process.env.SIGHTLINE_CFN_TEMPLATE_URL),
      // The quick-create link carries the ExternalId only right after generation (see POST external-id).
      quickCreateUrl: quickCreateUrl({ mode: state.mode ?? "saas", templateUrl: process.env.SIGHTLINE_CFN_TEMPLATE_URL, region: onboardingRegion(state.regions), scannerPrincipalArn: scanner }),
      terraform: terraformSnippet({ scannerPrincipalArn: scanner, includeBedrock: false }),
    },
  };
}

export async function llmSetupStatus(store: ScanStore, deps: Pick<SetupDeps, "explainerConfigured"> = defaultSetupDeps) {
  const [state, aws, enabled, hasScan, explainer] = await Promise.all([
    loadLlmSetup(store),
    store.getSetupState("aws"),
    moduleEnabled(store, "llm"),
    hasModuleScan(store, "llm"),
    deps.explainerConfigured().catch(() => false),
  ]);
  const awsReady = awsSetupReady(aws);
  const view = { ...state, enabled, explainerConfigured: explainer };
  const scanner = (await resolveScannerPrincipal()).arn ?? SCANNER_PRINCIPAL_PLACEHOLDER;
  return {
    module: "llm" as const,
    state: toPublicLlm(view),
    hasScan,
    /** The AWS module's role is tested and can be reused (offered, never required). */
    awsReady,
    awsAccountId: awsReady ? aws?.accountId : undefined,
    checklist: llmChecklist(view, { hasScan }),
    role: {
      scannerPrincipalArn: scanner,
      templatePath: LLM_ROLE_TEMPLATE_PATH,
      templateConfigured: Boolean(process.env.SIGHTLINE_LLM_CFN_TEMPLATE_URL),
      quickCreateUrl: quickCreateUrl({ mode: "saas", templateUrl: process.env.SIGHTLINE_LLM_CFN_TEMPLATE_URL, region: state.bedrock.region, scannerPrincipalArn: scanner, stackName: "SightlineBedrockReadOnly" }),
      terraform: llmTerraformSnippet(scanner),
      actions: LLM_BEDROCK_ROLE_ACTIONS,
    },
  };
}

export type AwsSetupStatus = Awaited<ReturnType<typeof awsSetupStatus>>;
export type LlmSetupStatus = Awaited<ReturnType<typeof llmSetupStatus>>;

export function moduleSetupStatus(store: ScanStore, m: SetupModuleId) {
  return m === "aws" ? awsSetupStatus(store) : llmSetupStatus(store);
}

/** GET /api/setup: which modules are enabled, their progress and where /setup should go. */
export async function setupOverview(store: ScanStore) {
  const [aws, llm] = await Promise.all([awsSetupStatus(store), llmSetupStatus(store)]);
  const modules = [aws, llm].map((s) => ({
    id: s.module,
    enabled: s.state.enabled,
    started: s.state.step !== (s.module === "aws" ? "role" : "source") || s.state.enabled,
    completed: Boolean(s.state.completedAt),
    dismissed: s.state.dismissed,
    href: `/${s.module}/setup`,
    checklist: s.checklist,
  }));
  const enabled = modules.filter((m) => m.enabled);
  return {
    modules,
    /** /setup redirects straight to the guide when exactly one module is enabled. */
    redirectTo: enabled.length === 1 ? enabled[0]!.href : null,
    /** Nothing enabled or scanned yet: Home opens the /setup picker. */
    autoShow: enabled.length === 0 && !modules.some((m) => m.dismissed) && !aws.hasScan && !llm.hasScan,
  };
}
export type SetupOverview = Awaited<ReturnType<typeof setupOverview>>;

/* ───────────────────────────── patches ───────────────────────────── */

export async function patchAwsSetup(store: ScanStore, body: unknown) {
  const next = applyAwsPatch({ ...(await loadAwsSetup(store)), enabled: await moduleEnabled(store, "aws") }, body);
  await store.saveSetupState("aws", next);
  return awsSetupStatus(store);
}

export async function patchLlmSetup(store: ScanStore, body: unknown) {
  const awsReady = awsSetupReady(await store.getSetupState("aws"));
  const next = applyLlmPatch({ ...(await loadLlmSetup(store)), enabled: await moduleEnabled(store, "llm") }, body, { awsReady });
  await store.saveSetupState("llm", next);
  return llmSetupStatus(store);
}

/* ───────────────────────────── External IDs ───────────────────────────── */

function requireEncryption() {
  if (!canEncrypt()) throw new SetupError("Set SIGHTLINE_ENCRYPTION_KEY (or SIGHTLINE_KMS_KEY_ID) so the External ID can be stored encrypted.", 503);
}

/** Generate + seal a new ExternalId for the module's role. The full value is returned exactly once. */
export async function issueExternalId(store: ScanStore, m: SetupModuleId): Promise<{ externalId: string; masked: string; quickCreateUrl: string | null }> {
  requireEncryption();
  const externalId = generateExternalId();
  const masked = maskSecret(externalId);
  const now = new Date().toISOString();
  const scanner = (await resolveScannerPrincipal()).arn ?? SCANNER_PRINCIPAL_PLACEHOLDER;
  if (m === "aws") {
    const s = await loadAwsSetup(store);
    const next: AwsSetupState = { ...s, enabled: true, externalIdEnc: await sealSecret(externalId, EXTERNAL_ID_PURPOSE), externalIdMasked: masked, updatedAt: now };
    delete next.testedAt;
    delete next.connectionId;
    delete next.probes;
    await store.saveSetupState("aws", next);
    return {
      externalId,
      masked,
      quickCreateUrl: quickCreateUrl({ mode: s.mode ?? "saas", templateUrl: process.env.SIGHTLINE_CFN_TEMPLATE_URL, region: onboardingRegion(s.regions), externalId, scannerPrincipalArn: scanner }),
    };
  }
  const s = await loadLlmSetup(store);
  const next: LlmSetupState = {
    ...s,
    enabled: true,
    bedrock: { ...s.bedrock, externalIdEnc: await sealSecret(externalId, LLM_EXTERNAL_ID_PURPOSE), externalIdMasked: masked },
    updatedAt: now,
  };
  delete next.bedrock.verifiedAt;
  delete next.bedrock.probes;
  await store.saveSetupState("llm", next);
  return {
    externalId,
    masked,
    quickCreateUrl: quickCreateUrl({ mode: "saas", templateUrl: process.env.SIGHTLINE_LLM_CFN_TEMPLATE_URL, region: s.bedrock.region, externalId, scannerPrincipalArn: scanner, stackName: "SightlineBedrockReadOnly" }),
  };
}

/* ───────────────────────────── role onboarding kit ───────────────────────────── */

/**
 * Admin-only: the stored External ID (unsealed) plus the scanner principal,
 * region and the configured quick-create template URL, for the CloudFormation
 * and manual-console onboarding tabs. Audited as a read of the External ID.
 */
/**
 * Region for the onboarding CLI: the app's own AWS_REGION when the setup still
 * has the built-in default (["us-east-1"], i.e. the admin hasn't picked regions
 * on step 2 yet), otherwise the first selected scan region.
 */
export function onboardingRegion(selected: readonly string[] | undefined, env: Record<string, string | undefined> = process.env): string {
  const app = appAwsRegion(env);
  if (!selected || selected.length === 0) return app;
  if (selected.length === 1 && selected[0] === "us-east-1") return app;
  return selected[0]!;
}

export async function roleKit(store: ScanStore, m: SetupModuleId, request?: Request) {
  const principal = await resolveScannerPrincipal();
  const scanner = principal.arn ?? SCANNER_PRINCIPAL_PLACEHOLDER;
  let externalId: string | null = null;
  let region = "us-east-1";
  let templateUrl: string | undefined;
  if (m === "aws") {
    const s = await loadAwsSetup(store);
    region = onboardingRegion(s.regions);
    templateUrl = process.env.SIGHTLINE_CFN_TEMPLATE_URL?.trim();
    if (s.externalIdEnc) externalId = (await openSecret(s.externalIdEnc, EXTERNAL_ID_PURPOSE)).value;
  } else {
    const s = await loadLlmSetup(store);
    region = onboardingRegion([s.bedrock.region]);
    templateUrl = process.env.SIGHTLINE_LLM_CFN_TEMPLATE_URL?.trim();
    if (s.bedrock.externalIdEnc) externalId = (await openSecret(s.bedrock.externalIdEnc, LLM_EXTERNAL_ID_PURPOSE)).value;
  }
  if (externalId && request) {
    const auth = await authorizeRequest(request).catch(() => null);
    const actor = auth && auth.ok ? { sub: auth.principal.sub, email: auth.principal.email, role: auth.principal.role, via: auth.principal.via } : { sub: "unknown" };
    await audit({ action: "setup.external-id-viewed", actor, target: `${m} role onboarding`, ip: clientIp(request.headers) });
  }
  return {
    module: m,
    externalId,
    scannerPrincipalArn: scanner,
    scannerPrincipalConfigured: !scanner.includes("YOUR_"),
    scannerPrincipalKind: principal.kind,
    appRegion: appAwsRegion(),
    region,
    templateUrl: isValidTemplateUrl(templateUrl) ? templateUrl : null,
  };
}

/** Admin-only: the customer-role template with parameter defaults prefilled. */
export async function prefilledRoleTemplate(store: ScanStore, opts: { enableBedrock?: boolean; bedrockInvocationLogBucket?: string } = {}, m: SetupModuleId = "aws"): Promise<string> {
  if (m === "llm") {
    const l = await loadLlmSetup(store);
    if (opts.bedrockInvocationLogBucket && !isValidLogBucket(opts.bedrockInvocationLogBucket)) throw new SetupError("Invalid bucket name.");
    return prefilledTemplate(
      {
        externalId: l.bedrock.externalIdEnc ? (await openSecret(l.bedrock.externalIdEnc, LLM_EXTERNAL_ID_PURPOSE)).value : "",
        scannerPrincipalArn: (await resolveScannerPrincipal()).arn ?? SCANNER_PRINCIPAL_PLACEHOLDER,
        bedrockInvocationLogBucket: opts.bedrockInvocationLogBucket,
      },
      "llm"
    );
  }
  const s = await loadAwsSetup(store);
  const externalId = s.externalIdEnc ? (await openSecret(s.externalIdEnc, EXTERNAL_ID_PURPOSE)).value : "";
  if (opts.bedrockInvocationLogBucket && !isValidLogBucket(opts.bedrockInvocationLogBucket)) throw new SetupError("Invalid bucket name.");
  return prefilledTemplate({
    externalId,
    scannerPrincipalArn: (await resolveScannerPrincipal()).arn ?? SCANNER_PRINCIPAL_PLACEHOLDER,
    enableBedrock: opts.enableBedrock,
    bedrockInvocationLogBucket: opts.bedrockInvocationLogBucket,
  });
}

/* ───────────────────────────── role tests ───────────────────────────── */

async function assume(deps: SetupDeps, roleArn: string, externalId: string, region: string): Promise<AssumeRoleResult> {
  try {
    return await deps.assume({ roleArn, externalId, region });
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).split(externalId).join("****");
    throw new SetupError(
      `Could not assume the role: ${msg.slice(0, 200)}. Check the trust policy allows ${getScannerPrincipalArn()} with this External ID, and that the stack finished creating.`
    );
  }
}

async function awsCredentialsFromState(s: AwsSetupState): Promise<{ roleArn: string; externalId: string }> {
  if (!s.roleArn) throw new SetupError("Paste the role ARN first.");
  if (!s.externalIdEnc) throw new SetupError("Generate an External ID first.");
  return { roleArn: s.roleArn, externalId: (await openSecret(s.externalIdEnc, EXTERNAL_ID_PURPOSE)).value };
}

/** AWS guide: assume the role, run per-permission probes, save the connection when required ones pass. */
export async function testAwsConnection(store: ScanStore, deps: SetupDeps = defaultSetupDeps) {
  const s = await loadAwsSetup(store);
  const { roleArn, externalId } = await awsCredentialsFromState(s);
  const region = s.regions[0] ?? "us-east-1";
  const assumed = await assume(deps, roleArn, externalId, region);
  const probes = await runProbes(deps.awsProbes(assumed.credentials, region), { scope: s.scope });
  const ok = !probes.some((p) => p.required && p.status === "fail");
  let connectionId = s.connectionId;
  if (ok) {
    const conn = await deps.saveConnection({
      id: connectionId,
      kind: s.scope,
      ...(s.scope === "organization"
        ? {
            organization: {
              memberRoleName: s.org.memberRoleName,
              ...(s.org.include.length ? { includeAccounts: s.org.include } : {}),
              ...(s.org.exclude.length ? { excludeAccounts: s.org.exclude } : {}),
              ...(s.org.ouIds.length ? { ouIds: s.org.ouIds } : {}),
            },
          }
        : {}),
      roleArn,
      externalId,
      region,
      accountId: assumed.accountId,
      assumedRoleArn: assumed.assumedRoleArn,
      accountLabel: "AWS setup guide",
    });
    connectionId = conn.id;
  }
  const now = new Date().toISOString();
  const costExplorerEnabled = probes.find((p) => p.id === "ce")?.status === "pass";
  const next: AwsSetupState = { ...s, enabled: true, probes, testedAt: now, accountId: assumed.accountId, connectionId: ok ? connectionId : undefined, costExplorerEnabled, updatedAt: now };
  await store.saveSetupState("aws", next);
  return { ok, accountId: assumed.accountId, probes, costExplorerEnabled };
}

/** Credentials the LLM module uses: its dedicated role, or (when chosen) the AWS module's tested role. */
async function llmRole(store: ScanStore, s: LlmSetupState): Promise<{ roleArn: string; externalId: string; connectionId?: string }> {
  if (s.bedrock.roleMode === "reuse-aws") {
    const aws = await store.getSetupState("aws");
    if (!aws || !awsSetupReady(aws)) throw new SetupError("The AWS module isn't connected. Switch to a dedicated Bedrock role.");
    return { ...(await awsCredentialsFromState(aws)), connectionId: aws.connectionId };
  }
  if (!s.bedrock.roleArn) throw new SetupError("Paste the Bedrock role ARN first.");
  if (!s.bedrock.externalIdEnc) throw new SetupError("Generate an External ID first.");
  return { roleArn: s.bedrock.roleArn, externalId: (await openSecret(s.bedrock.externalIdEnc, LLM_EXTERNAL_ID_PURPOSE)).value };
}

/** LLM guide: assume the Bedrock role and run Bedrock / CloudWatch / Cost Explorer probes. Saves no AWS connection. */
export async function testBedrock(store: ScanStore, deps: SetupDeps = defaultSetupDeps) {
  const s = await loadLlmSetup(store);
  const { roleArn, externalId } = await llmRole(store, s);
  const assumed = await assume(deps, roleArn, externalId, s.bedrock.region);
  const probes = await runProbes(deps.bedrockProbes(assumed.credentials, s.bedrock.region), { scope: "account" });
  const ok = !probes.some((p) => p.required && p.status === "fail");
  const now = new Date().toISOString();
  const next: LlmSetupState = {
    ...s,
    enabled: true,
    bedrock: { ...s.bedrock, probes, accountId: assumed.accountId, verifiedAt: ok ? now : undefined },
    updatedAt: now,
  };
  await store.saveSetupState("llm", next);
  return { ok, accountId: assumed.accountId, probes, costExplorerEnabled: probes.find((p) => p.id === "bedrock-ce")?.status === "pass" };
}

export function testModule(store: ScanStore, m: SetupModuleId, deps: SetupDeps = defaultSetupDeps) {
  return m === "aws" ? testAwsConnection(store, deps) : testBedrock(store, deps);
}

/* ───────────────────────────── first scan ───────────────────────────── */

/** Scan options for the module's first scan. AWS never collects AI spend; LLM never runs AWS checks. */
export async function moduleScanOptions(store: ScanStore, m: SetupModuleId): Promise<RunScanOptions> {
  if (m === "aws") {
    const s = await loadAwsSetup(store);
    const v = validateAwsStep("scan", s);
    if (!v.ok) throw new SetupError(Object.values(v.errors)[0]!);
    return {
      module: "aws",
      connectionId: s.connectionId,
      regions: s.regions,
      scope: s.scope,
      ...(s.scope === "organization"
        ? {
            memberRoleName: s.org.memberRoleName,
            ...(s.org.include.length ? { includeAccounts: s.org.include } : {}),
            ...(s.org.exclude.length ? { excludeAccounts: s.org.exclude } : {}),
            ...(s.org.ouIds.length ? { ouIds: s.org.ouIds } : {}),
          }
        : {}),
    };
  }
  const s = await loadLlmSetup(store);
  const awsReady = awsSetupReady(await store.getSetupState("aws"));
  const v = validateLlmStep("scan", s, { awsReady });
  if (!v.ok) throw new SetupError(Object.values(v.errors)[0]!);
  const role = await llmRole(store, s);
  return role.connectionId
    ? { module: "llm", connectionId: role.connectionId, regions: [s.bedrock.region], region: s.bedrock.region, scope: "account" }
    : {
        module: "llm",
        credentialMode: "saas-assume-role",
        roleArn: role.roleArn,
        externalId: role.externalId,
        regions: [s.bedrock.region],
        region: s.bedrock.region,
        scope: "account",
        accountLabel: "LLM · Bedrock",
      };
}

/**
 * Scan options from the LLM guide's verified Bedrock role, or undefined when
 * the guide isn't connected (POST /api/scan {module:"llm"} then falls back to
 * the active connection / ambient credentials).
 */
export async function llmGuideScanOptions(store: ScanStore): Promise<RunScanOptions | undefined> {
  const s = await store.getSetupState("llm");
  if (!s?.enabled || !s.bedrock.verifiedAt) return undefined;
  try {
    const role = await llmRole(store, s);
    const base = { module: "llm" as const, regions: [s.bedrock.region], region: s.bedrock.region, scope: "account" as const };
    return role.connectionId
      ? { ...base, connectionId: role.connectionId }
      : { ...base, credentialMode: "saas-assume-role", roleArn: role.roleArn, externalId: role.externalId, accountLabel: "LLM · Bedrock" };
  } catch {
    return undefined;
  }
}

/** Run the module's first (scoped) scan, then mark the guide complete. */
export async function runModuleScan(store: ScanStore, m: SetupModuleId, deps: SetupDeps = defaultSetupDeps) {
  const options = await moduleScanOptions(store, m);
  const result = await deps.scan(options, store);
  await completeSetup(store, m, result.scanRun.id);
  return { runId: result.scanRun.id, module: m, findings: result.findings.length, opportunities: result.opportunities.length, aiSpend: Boolean(result.aiSpend) };
}

export async function completeSetup(store: ScanStore, m: SetupModuleId, runId?: string) {
  const now = new Date().toISOString();
  if (m === "aws") {
    const s = await loadAwsSetup(store);
    await store.saveSetupState("aws", { ...s, enabled: true, step: "scan", completedAt: now, ...(runId ? { firstScanRunId: runId } : {}), updatedAt: now });
  } else {
    const s = await loadLlmSetup(store);
    await store.saveSetupState("llm", { ...s, enabled: true, step: "scan", completedAt: now, ...(runId ? { firstScanRunId: runId } : {}), updatedAt: now });
  }
}
