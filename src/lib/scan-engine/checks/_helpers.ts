import type { Check, Finding, ScanContext } from "../types";
import { FIXTURE_FINDINGS } from "../fixtures";
import { isAccessDenied, permissionFailureFinding } from "../aws-client";

/**
 * Shared wrapper for read-only checks: fixtures in fixture mode, and an
 * access-denied error becomes a permission finding (never a false "clean").
 */
export async function guardedRun(
  check: Pick<Check, "id" | "name" | "pillar">,
  ctx: ScanContext,
  actions: readonly string[],
  fn: (accountId: string) => Promise<Finding[]>
): Promise<Finding[]> {
  if (ctx.useFixtures) return FIXTURE_FINDINGS.filter((f) => f.checkId === check.id);
  const accountId = ctx.accountId ?? "unknown";
  try {
    return await fn(accountId);
  } catch (err) {
    if (isAccessDenied(err)) {
      return [
        permissionFailureFinding({
          checkId: check.id,
          name: check.name,
          pillar: check.pillar,
          region: ctx.region,
          accountId,
          err,
          requiredActions: [...actions],
        }),
      ];
    }
    throw err;
  }
}

/** Tag keys read for the environment, and values that mean "not production". */
export const ENV_TAG_KEYS = ["environment", "env", "stage", "tier"];
export const NON_PROD_VALUES = new Set([
  "dev", "development", "test", "testing", "qa", "uat", "staging", "stage", "stg",
  "sandbox", "sbx", "nonprod", "non-prod", "non-production", "demo", "preview",
]);

/** True only when an environment tag explicitly says non-production (untagged = unknown = false). */
export function isNonProd(tags: Record<string, string> | undefined): boolean {
  if (!tags) return false;
  for (const [k, v] of Object.entries(tags)) {
    if (ENV_TAG_KEYS.includes(k.toLowerCase()) && NON_PROD_VALUES.has(v.trim().toLowerCase())) return true;
  }
  return false;
}

/**
 * Previous-generation EC2 families (AWS "Previous generation instances" page).
 * RDS classes use the same families with a "db." prefix.
 */
export const PREVIOUS_GEN_FAMILIES = new Set([
  "t1", "t2", "m1", "m2", "m3", "m4", "c1", "c3", "c4", "r3", "r4", "i2", "d2", "g2", "g3", "p2", "x1", "x1e", "cc2", "cr1", "hs1",
]);

/** "m4.large" / "db.m4.large" → "m4" when it is previous generation, else undefined. */
export function previousGenFamily(instanceType: string | undefined): string | undefined {
  if (!instanceType) return undefined;
  const t = instanceType.replace(/^db\./, "");
  const family = t.split(".")[0]!.toLowerCase();
  return PREVIOUS_GEN_FAMILIES.has(family) ? family : undefined;
}

export function daysBetween(a: Date, b: Date): number {
  return Math.floor((b.getTime() - a.getTime()) / 86_400_000);
}

export function tagListToRecord(tags: { Key?: string; Value?: string }[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of tags ?? []) if (t.Key) out[t.Key] = t.Value ?? "";
  return out;
}
