import type { AwsSetupStatus, LlmSetupStatus, SetupOverview } from "@/lib/setup/service";
import type { AwsSetupPatch, LlmSetupPatch, ProbeResult, SetupModuleId } from "@/lib/setup/state";

export type { AwsSetupStatus, LlmSetupStatus, SetupOverview };

export interface ExplainerInput {
  provider: "bedrock" | "openai" | "openrouter";
  apiKey?: string;
  model?: string;
}

export interface TestResult {
  ok: boolean;
  accountId?: string;
  probes: ProbeResult[];
  costExplorerEnabled?: boolean;
}

/** One module's guide; live (fetch) in the app, fake data in /demo. */
export interface ModuleSetupApi<Status, Patch> {
  status(): Promise<Status>;
  patch(p: Patch): Promise<Status>;
  issueExternalId(): Promise<{ externalId: string; masked: string; quickCreateUrl: string | null }>;
  test(): Promise<TestResult>;
  /** Module-scoped first scan; marks the guide complete. */
  scan(): Promise<{ runId?: string }>;
}

export type AwsSetupApi = ModuleSetupApi<AwsSetupStatus, AwsSetupPatch>;
export type LlmSetupApi = ModuleSetupApi<LlmSetupStatus, LlmSetupPatch> & {
  saveExplainer(input: ExplainerInput): Promise<{ masked?: string }>;
};

export interface SetupOverviewApi {
  overview(): Promise<SetupOverview>;
  setEnabled(m: SetupModuleId, enabled: boolean): Promise<void>;
}
