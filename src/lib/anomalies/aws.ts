/** Read AWS Cost Anomaly Detection results (ce:GetAnomalies). Read-only. */
import { CostExplorerClient, GetAnomaliesCommand } from "@aws-sdk/client-cost-explorer";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { severityFor, type CostAnomaly } from "./detector";
import { awsConfig } from "@/lib/aws/endpoint";

export interface CeLike {
  send(cmd: unknown): Promise<unknown>;
}

interface AwsAnomaly {
  AnomalyId?: string;
  AnomalyStartDate?: string;
  AnomalyEndDate?: string;
  DimensionValue?: string;
  MonitorArn?: string;
  RootCauses?: { Service?: string; Region?: string; LinkedAccount?: string; UsageType?: string }[];
  Impact?: { MaxImpact?: number; TotalImpact?: number; TotalActualSpend?: number; TotalExpectedSpend?: number; TotalImpactPercentage?: number };
}

export function mapAwsAnomaly(a: AwsAnomaly, currency = "USD"): CostAnomaly {
  const impact = a.Impact?.TotalImpact ?? a.Impact?.MaxImpact ?? 0;
  const actual = a.Impact?.TotalActualSpend ?? 0;
  const expected = a.Impact?.TotalExpectedSpend ?? Math.max(0, actual - impact);
  const rc = (a.RootCauses ?? []).map((r) => ({ service: r.Service, region: r.Region, account: r.LinkedAccount, usageType: r.UsageType }));
  const where = rc
    .slice(0, 3)
    .map((r) => [r.service, r.usageType, r.region, r.account && `account ${r.account}`].filter(Boolean).join(" / "))
    .filter(Boolean);
  const pct = a.Impact?.TotalImpactPercentage;
  return {
    id: `aws-${a.AnomalyId ?? "unknown"}`,
    source: "aws",
    date: (a.AnomalyStartDate ?? "").slice(0, 10),
    endDate: a.AnomalyEndDate?.slice(0, 10),
    dimension: "AWS monitor",
    group: a.DimensionValue ?? "(account)",
    actual: Math.round(actual * 100) / 100,
    expected: Math.round(expected * 100) / 100,
    impact: Math.round(impact * 100) / 100,
    pct: pct === undefined ? null : pct / 100,
    zScore: null,
    severity: severityFor(impact),
    currency,
    drivers: [],
    monitorArn: a.MonitorArn,
    rootCauses: rc,
    explanation: `AWS Cost Anomaly Detection flagged ${a.DimensionValue ?? "spend"} from ${(a.AnomalyStartDate ?? "").slice(0, 10)}${a.AnomalyEndDate ? ` to ${a.AnomalyEndDate.slice(0, 10)}` : ""}: $${impact.toFixed(2)} above expected${where.length ? `. Root causes: ${where.join("; ")}` : ""}.`,
  };
}

export async function fetchAwsAnomalies(opts: { start: string; end: string; credentials?: AwsCredentialProvider; client?: CeLike; maxPages?: number }): Promise<CostAnomaly[]> {
  const client: CeLike = opts.client ?? new CostExplorerClient(awsConfig(opts.credentials ? { region: "us-east-1", credentials: opts.credentials } : { region: "us-east-1" }));
  const out: CostAnomaly[] = [];
  let token: string | undefined;
  let pages = 0;
  do {
    const res = (await client.send(new GetAnomaliesCommand({ DateInterval: { StartDate: opts.start, EndDate: opts.end }, NextPageToken: token, MaxResults: 100 }))) as { Anomalies?: AwsAnomaly[]; NextPageToken?: string };
    for (const a of res.Anomalies ?? []) out.push(mapAwsAnomaly(a));
    token = res.NextPageToken;
    pages++;
  } while (token && pages < (opts.maxPages ?? 5));
  return out;
}
