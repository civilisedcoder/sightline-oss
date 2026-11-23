import type { CostOpportunity } from "@/lib/scan-engine/cost-opportunity";
import type { SetupModuleId, SetupStateFor } from "@/lib/setup/state";
import type { ScanResult, ScanRun, ScanScope } from "@/lib/scan-engine/types";

export const DEFAULT_TENANT_ID = "default";
export const MAX_STORED_RUNS = 50;

/** Filter for "latest run": both optional; omitted = any. */
export interface ScopeFilter {
  scope?: ScanScope;
  connectionId?: string;
  /** Only runs that cover this module: its own scans plus legacy combined ("all") scans. */
  module?: "aws" | "llm";
}

export function coversModule(runModule: string | undefined, wanted?: "aws" | "llm"): boolean {
  if (!wanted) return true;
  const m = runModule ?? "all";
  return m === "all" || m === wanted;
}

/**
 * Persistence for scan runs and their results. File-backed by default
 * (`.data/`), Postgres when DATABASE_URL is set. Never stores credentials.
 */
export interface ScanStore {
  readonly kind: "file" | "memory" | "postgres";
  /** Save a finished scan (run metadata + findings + opportunities). */
  saveScan(result: ScanResult): Promise<void>;
  /** Latest finished scan matching the filter. */
  getLatestScan(filter?: ScopeFilter): Promise<ScanResult | undefined>;
  /** Full stored scan by run id. */
  getScan(runId: string): Promise<ScanResult | undefined>;
  getRun(runId: string): Promise<ScanRun | undefined>;
  /** Run metadata, newest first. */
  listRuns(limit?: number): Promise<ScanRun[]>;
  /** Opportunity from the newest stored scan that contains it. */
  findOpportunity(id: string): Promise<CostOpportunity | undefined>;
  /** Guided-setup progress, one record per tenant per module. Holds no plaintext secrets. */
  getSetupState<M extends SetupModuleId>(moduleId: M): Promise<SetupStateFor<M> | undefined>;
  saveSetupState<M extends SetupModuleId>(moduleId: M, state: SetupStateFor<M>): Promise<void>;
}

export function scopeOf(result: Pick<ScanResult, "scope">): ScanScope {
  return result.scope ?? "account";
}

export function matchesFilter(
  r: { scope?: ScanScope; connectionId?: string; module?: string },
  filter: ScopeFilter = {}
): boolean {
  if (!coversModule(r.module, filter.module)) return false;
  if (filter.scope && (r.scope ?? "account") !== filter.scope) return false;
  if (filter.connectionId && r.connectionId !== filter.connectionId) return false;
  return true;
}
