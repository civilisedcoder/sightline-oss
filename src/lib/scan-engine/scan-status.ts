import type {
  AccountScanStatus,
  GlobalScanStatus,
  RegionRunStatus,
  RegionScanStatus,
  ScanRunStatus,
} from "./types";

export function statusFor(checksRun: number, checksFailed: number): RegionRunStatus {
  if (checksFailed === 0) return "succeeded";
  return checksFailed < checksRun ? "partial" : "failed";
}

/** Run status of one account: its regions + global checks. */
export function overallStatus(
  regionStatuses: RegionScanStatus[],
  global: GlobalScanStatus
): ScanRunStatus {
  const failed = regionStatuses.filter((r) => r.status === "failed").length;
  const allRegionsFailed = regionStatuses.length > 0 && failed === regionStatuses.length;
  const globalFailedOrEmpty = global.checksRun === 0 || global.status === "failed";
  if (allRegionsFailed && globalFailedOrEmpty) return "failed";
  if (global.checksRun === 0 && regionStatuses.length === 0) return "succeeded";
  const anyIssue =
    failed > 0 ||
    regionStatuses.some((r) => r.status === "partial") ||
    global.status !== "succeeded";
  return anyIssue ? "partial" : "succeeded";
}

/**
 * Org run status: failed when no account could be scanned (or none were
 * selected), succeeded when every account succeeded, otherwise partial.
 */
export function organizationStatus(accounts: Pick<AccountScanStatus, "status">[]): ScanRunStatus {
  if (accounts.length === 0) return "failed";
  if (accounts.every((a) => a.status === "failed")) return "failed";
  if (accounts.every((a) => a.status === "succeeded")) return "succeeded";
  return "partial";
}

/** Sum global statuses of several accounts into one. */
export function aggregateGlobal(globals: GlobalScanStatus[]): GlobalScanStatus {
  const checksRun = globals.reduce((s, g) => s + g.checksRun, 0);
  const checksFailed = globals.reduce((s, g) => s + g.checksFailed, 0);
  return {
    status: statusFor(checksRun, checksFailed),
    checksRun,
    checksFailed,
    findingCount: globals.reduce((s, g) => s + g.findingCount, 0),
    errors: globals.flatMap((g) => g.errors),
  };
}

export function regionCounts(regionStatuses: RegionScanStatus[]) {
  return {
    regionsSucceeded: regionStatuses.filter((r) => r.status === "succeeded").length,
    regionsPartial: regionStatuses.filter((r) => r.status === "partial").length,
    regionsFailed: regionStatuses.filter((r) => r.status === "failed").length,
  };
}
