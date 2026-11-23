/**
 * Network flow cost orchestration: topology + flow logs + bill → report.
 * Read-only throughout; results cached in-process (Athena / Logs Insights /
 * Cost Explorer each cost money per query).
 */
import type { AthenaLike } from "@/lib/cost-data/athena";
import type { CurConfig } from "@/lib/cost-data/config";
import { getSightlineCurrency } from "@/lib/scan-engine/cost-opportunity";
import type { LogsInsightsApi } from "@/lib/scan-engine/logs-api";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { attribute, natHourRates } from "./attribute";
import { fetchCeTransfer, fetchCurTransfer, type BillResult } from "./bill";
import { networkFlowConfigFromEnv } from "./config";
import { fixtureNetworkFlowReport } from "./fixtures";
import { readAthenaFlows, readInsightsFlows, readS3Flows } from "./sources";
import { loadTopology, type Ec2Factory } from "./topology";
import type { FlowReadResult, NetworkFlowConfig, NetworkFlowReport } from "./types";

type Sender = { send: (cmd: any) => Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

export const DEFAULT_DAYS = 14;
export const MAX_DAYS = 31;

export class NetworkFlowNotConfigured extends Error {
  constructor() {
    super("Connect a VPC Flow Logs source first (Athena table, CloudWatch Logs groups or S3 bucket).");
  }
}

/** [start, end) ending yesterday (UTC): today's bill and flow logs are still incomplete. */
export function networkFlowWindow(days: number, now = new Date()): { start: string; end: string } {
  const d = Math.min(Math.max(Math.floor(days) || DEFAULT_DAYS, 1), MAX_DAYS);
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  const start = new Date(end.getTime() - d * 86_400_000);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

export interface NetworkFlowDeps {
  ec2?: Ec2Factory;
  athena?: AthenaLike;
  logs?: LogsInsightsApi;
  s3?: (region: string, credentials?: AwsCredentialProvider) => Sender;
  ce?: Sender;
  sleep?: (ms: number) => Promise<void>;
  /** Inject a bill (tests / Floci, whose Cost Explorer has no data-transfer lines). */
  bill?: (w: { start: string; end: string }) => Promise<BillResult>;
}

export interface NetworkFlowInput {
  config?: NetworkFlowConfig;
  cur?: CurConfig;
  credentials?: AwsCredentialProvider;
  regions: string[];
  accountId?: string;
  days?: number;
  now?: Date;
  deps?: NetworkFlowDeps;
}

export async function buildNetworkFlowReport(input: NetworkFlowInput): Promise<NetworkFlowReport> {
  const config = input.config ?? networkFlowConfigFromEnv();
  if (!config) throw new NetworkFlowNotConfigured();
  const deps = input.deps ?? {};
  const w = networkFlowWindow(input.days ?? DEFAULT_DAYS, input.now);
  const regions = [...new Set(input.regions.length ? input.regions : [config.region])];
  const topo = await loadTopology(regions, input.credentials, deps.ec2);
  let flow: FlowReadResult;
  if (config.source === "athena") flow = await readAthenaFlows(config, w, { credentials: input.credentials, athena: deps.athena, sleep: deps.sleep });
  else if (config.source === "logs-insights") flow = await readInsightsFlows(config, w, topo, { credentials: input.credentials, logs: deps.logs, sleep: deps.sleep });
  else flow = await readS3Flows(config, w, topo, { accountId: input.accountId ?? "", credentials: input.credentials, s3: deps.s3 });

  let bill: BillResult;
  const warnings: string[] = [];
  if (deps.bill) bill = await deps.bill(w);
  else if (input.cur) {
    try {
      bill = await fetchCurTransfer(input.cur, w, { credentials: input.credentials, athena: deps.athena, sleep: deps.sleep });
    } catch (err) {
      warnings.push(`CUR query failed (${(err instanceof Error ? err.message : String(err)).slice(0, 160)}); used Cost Explorer instead.`);
      bill = await fetchCeTransfer(w, { credentials: input.credentials, ce: deps.ce });
    }
  } else bill = await fetchCeTransfer(w, { credentials: input.credentials, ce: deps.ce });
  const configured = getSightlineCurrency();
  if (bill.summary.currency.toUpperCase() !== configured) warnings.push(`The bill is in ${bill.summary.currency} but SIGHTLINE_CURRENCY is ${configured}. Sightline doesn't convert currencies; figures are shown in ${bill.summary.currency}.`);
  const report = attribute({
    flow,
    bill: { ...bill.summary, warnings: [...bill.summary.warnings, ...warnings] },
    topo,
    window: w,
    source: config.source,
    accountId: input.accountId ?? "unknown",
    natHourRate: natHourRates(bill.raw),
    now: input.now,
  });
  if (!bill.summary.lines.some((l) => l.cost > 0)) report.warnings.push("The bill has no data-transfer charges in this window, so nothing is priced (traffic volumes are still shown).");
  return report;
}

const TTL_MS = 6 * 60 * 60 * 1000;
const cache = new Map<string, { at: number; value: NetworkFlowReport }>();

export async function getNetworkFlowReport(input: NetworkFlowInput & { demo?: boolean; refresh?: boolean }): Promise<NetworkFlowReport> {
  if (input.demo) return fixtureNetworkFlowReport(getSightlineCurrency() === "GBP" ? "GBP" : "USD", input.now);
  const key = JSON.stringify([input.config ?? networkFlowConfigFromEnv() ?? null, input.cur ?? null, input.regions, input.accountId, input.days ?? DEFAULT_DAYS]);
  const hit = cache.get(key);
  if (hit && !input.refresh && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = await buildNetworkFlowReport(input);
  cache.set(key, { at: Date.now(), value });
  return value;
}

export function clearNetworkFlowCache() {
  cache.clear();
}
