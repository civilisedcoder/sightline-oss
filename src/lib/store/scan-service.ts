/**
 * Run a scan with the per-scope guard and persist the result.
 */

import { randomUUID } from "crypto";
import { rememberOpportunities } from "@/lib/llm/explain/opportunity-registry";
import { runScan, type RunScanOptions } from "@/lib/scan-engine/runner";
import type { ScanResult } from "@/lib/scan-engine/types";
import { getScanStore } from "./index";
import { requestScopeKey, withScanLock } from "./scan-lock";
import type { ScanStore } from "./types";

export async function executeAndStoreScan(
  options: RunScanOptions,
  deps: { store?: ScanStore; run?: (o: RunScanOptions) => Promise<ScanResult> } = {}
): Promise<ScanResult> {
  const runId = randomUUID();
  const key = requestScopeKey({ scope: options.scope, connectionId: options.connectionId, module: options.module });
  return withScanLock(key, runId, async () => {
    const result = await (deps.run ?? runScan)({ ...options, runId });
    await (deps.store ?? getScanStore()).saveScan(result);
    rememberOpportunities(result.opportunities);
    return result;
  });
}
