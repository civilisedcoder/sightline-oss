/**
 * ScanRun metadata access, now backed by the ScanStore (src/lib/store).
 * Kept for existing imports; persistence happens in executeAndStoreScan.
 */

import { getScanStore, MAX_STORED_RUNS } from "@/lib/store";
import type { ScanRun } from "./types";

export { MAX_STORED_RUNS };

export async function listScanRuns(limit = 20): Promise<ScanRun[]> {
  return getScanStore().listRuns(limit);
}

export async function getScanRun(id: string): Promise<ScanRun | undefined> {
  return getScanStore().getRun(id);
}
