/**
 * Server-side glue: which credentials and CUR config the cost explorer uses.
 * Credentials come from the AWS module's tested connection (AssumeRole with
 * ExternalId); in-account deployments without one use ambient credentials.
 */
import { assumeCustomerRole, getConnection } from "@/lib/connect";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import type { ScanStore } from "@/lib/store/types";
import type { AwsSetupState } from "@/lib/setup/state";
import { runAthenaQuery, type AthenaLike } from "./athena";
import { curConfigFromEnv, type CurConfig } from "./config";
import { buildCurProbeQuery } from "./cur-sql";
import { customCostSource } from "@/lib/custom-providers/source";
import { aiCostSource } from "@/lib/plugins/hooks";

export async function awsCostCredentials(state: AwsSetupState | undefined): Promise<AwsCredentialProvider | undefined> {
  const conn = await getConnection(state?.connectionId);
  if (!conn?.roleArn || !conn.externalId) return undefined; // in-account: ambient credentials
  const assumed = await assumeCustomerRole({ roleArn: conn.roleArn, externalId: conn.externalId, region: conn.region ?? "us-east-1" });
  return assumed.credentials;
}

/** Setup-state CUR config wins over env (env is the in-account default). */
export function effectiveCurConfig(state: AwsSetupState | undefined, env: NodeJS.ProcessEnv = process.env): CurConfig | undefined {
  return state?.cur ?? curConfigFromEnv(env);
}

export interface CurTestDeps {
  credentials?: (s: AwsSetupState | undefined) => Promise<AwsCredentialProvider | undefined>;
  athena?: AthenaLike;
  sleep?: (ms: number) => Promise<void>;
}

/** Run a tiny read-only probe against the CUR table and record the result in setup state. */
export async function testCurConnection(store: ScanStore, deps: CurTestDeps = {}) {
  const s = (await store.getSetupState("aws")) as AwsSetupState | undefined;
  const cur = effectiveCurConfig(s);
  if (!cur) return { ok: false, message: "Add the Glue database, table, Athena workgroup and region from the CUR stack outputs first." };
  let ok = false;
  let message: string;
  let periods: { billingPeriod: string; lineItems: number }[] = [];
  try {
    const creds = await (deps.credentials ?? awsCostCredentials)(s);
    const res = await runAthenaQuery(buildCurProbeQuery(cur), { workgroup: cur.workgroup, region: cur.region, credentials: creds, client: deps.athena, sleep: deps.sleep, timeoutMs: 45_000 });
    periods = res.rows.map((r) => ({ billingPeriod: r[0] ?? "", lineItems: Number(r[1] ?? 0) }));
    ok = true;
    message = periods.length
      ? `Read ${periods.length} billing period(s) from ${cur.database}.${cur.table}.`
      : "Connected, but the table is empty. The first export can take up to 24 hours; re-run the crawler after it lands.";
  } catch (err) {
    message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
  }
  if (s) {
    const now = new Date().toISOString();
    await store.saveSetupState("aws", { ...s, cur, curTestedAt: now, curTestOk: ok, curTestMessage: message, updatedAt: now });
  }
  return { ok, message, periods };
}

/**
 * Everything a cost-reading route needs: setup state, CUR config, credentials,
 * the tenant's imported custom providers and its reconciled AI spend (LLM
 * usage sources), included alongside AWS. Demo mode adds the demo LLM sources.
 */
export async function costContext(store: ScanStore, demo: boolean) {
  if (demo) return { state: undefined, deps: { demo: true as const, ai: aiCostSource({ demo: true }) }, credentials: undefined };
  const state = (await store.getSetupState("aws")) as AwsSetupState | undefined;
  const credentials = await awsCostCredentials(state);
  return { state, credentials, deps: { cur: effectiveCurConfig(state), credentials, custom: customCostSource(), ai: aiCostSource() } };
}
