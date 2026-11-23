import type { AwsCredentialProvider, Finding, Pillar } from "./types";

/**
 * Region label for findings from global services (IAM). IAM has no region, so
 * labelling these "us-east-1" would mislead region filters.
 */
export const GLOBAL_REGION = "global";

export function clientOpts(region: string, credentials?: AwsCredentialProvider) {
  return credentials ? { region, credentials } : { region };
}

/** True when an AWS SDK error is a missing-permission / access-denied style failure. */
export function isAccessDenied(err: unknown): boolean {
  const e = err as { name?: string; Code?: string; message?: string; $metadata?: { httpStatusCode?: number } };
  const code = `${e?.name ?? ""} ${e?.Code ?? ""} ${e?.message ?? ""}`.toLowerCase();
  return (
    code.includes("accessdenied") ||
    code.includes("unauthorizedoperation") ||
    code.includes("unauthorized") ||
    code.includes("not authorized") ||
    code.includes("authorizationerror") ||
    e?.$metadata?.httpStatusCode === 403
  );
}

export function permissionFailureFinding(opts: {
  checkId: string;
  name: string;
  pillar: Pillar;
  region: string;
  accountId: string;
  err: unknown;
  requiredActions: string[];
}): Finding {
  const message = opts.err instanceof Error ? opts.err.message : String(opts.err);
  return {
    id: `perm-${opts.checkId}-${opts.region}`,
    title: `Missing permission for check: ${opts.name}`,
    severity: "info",
    pillar: opts.pillar,
    region: opts.region,
    accountId: opts.accountId,
    evidence: `Check "${opts.checkId}" could not run (access denied or unauthorized): ${message}`,
    fixGuidance: `Grant the scanner role these read-only actions and re-run: ${opts.requiredActions.join(", ")}. Sightline never deletes or modifies resources.`,
    status: "open",
    checkId: opts.checkId,
  };
}

/** Inclusive lookback window used by idle-traffic cost checks (days). */
export const IDLE_LOOKBACK_DAYS = 14;

export function lookbackWindow(days = IDLE_LOOKBACK_DAYS): { start: Date; end: Date } {
  const end = new Date();
  const start = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);
  return { start, end };
}
