/**
 * Billed data transfer for the window: CUR 2.0 via Athena when configured,
 * otherwise one paginated Cost Explorer GetCostAndUsage (SERVICE × USAGE_TYPE,
 * UnblendedCost + UsageQuantity). Both are reads the cost explorer already uses.
 */
import { CostExplorerClient, GetCostAndUsageCommand } from "@aws-sdk/client-cost-explorer";
import { awsConfig } from "@/lib/aws/endpoint";
import { runAthenaQuery, type AthenaLike } from "@/lib/cost-data/athena";
import type { CurConfig } from "@/lib/cost-data/config";
import { ATHENA_IDENT_RE, billingPeriods, sqlStringLiteral, type BuiltQuery } from "@/lib/cost-data/cur-sql";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { classifyUsageType, usageTypeRegion } from "./usage-types";
import type { BillLine, BillSummary } from "./types";

type Sender = { send: (cmd: any) => Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface RawBillRow {
  service: string;
  usageType: string;
  region?: string;
  usage: number;
  cost: number;
}

export interface BillResult {
  summary: BillSummary;
  /** Every raw row (incl. NatGateway-Hours) for NAT hour rates. */
  raw: (RawBillRow & { region: string })[];
}

/** CUR rows for data transfer and NAT hours only; values bound as parameters. */
export function buildCurTransferQuery(ref: { database: string; table: string }, w: { start: string; end: string }): BuiltQuery {
  if (!ATHENA_IDENT_RE.test(ref.database) || !ATHENA_IDENT_RE.test(ref.table)) throw new Error("CUR database/table name is not a valid identifier");
  const periods = billingPeriods(w.start, w.end);
  const sql = [
    `SELECT line_item_product_code AS service, line_item_usage_type AS usage_type, COALESCE(product_region_code, '') AS region,`,
    `  SUM(line_item_usage_amount) AS usage, SUM(line_item_unblended_cost) AS cost, arbitrary(line_item_currency_code) AS currency`,
    `FROM "${ref.database}"."${ref.table}"`,
    `WHERE billing_period IN (${periods.map(() => "?").join(", ")})`,
    `  AND line_item_usage_start_date >= CAST(? AS TIMESTAMP)`,
    `  AND line_item_usage_start_date < CAST(? AS TIMESTAMP)`,
    `  AND line_item_line_item_type IN ('Usage', 'DiscountedUsage', 'SavingsPlanCoveredUsage')`,
    `  AND (line_item_usage_type LIKE '%Bytes%' OR line_item_usage_type LIKE '%NatGateway-Hours')`,
    `GROUP BY 1, 2, 3`,
  ].join("\n");
  return { sql, parameters: [...periods.map(sqlStringLiteral), sqlStringLiteral(`${w.start} 00:00:00`), sqlStringLiteral(`${w.end} 00:00:00`)] };
}

/** Classify raw rows into data-transfer bill lines. Non-transfer rows are dropped (NAT hours kept in raw). */
export function toBillLines(rows: RawBillRow[]): { lines: BillLine[]; raw: BillResult["raw"] } {
  const lines: BillLine[] = [];
  const raw: BillResult["raw"] = [];
  for (const r of rows) {
    const c = classifyUsageType(r.service, r.usageType, r.region || undefined);
    const region = r.region || c?.region || usageTypeRegion(r.usageType) || "unknown";
    raw.push({ ...r, region });
    if (!c) continue;
    lines.push({ region, ...(c.toRegion ? { toRegion: c.toRegion } : {}), service: r.service, usageType: r.usageType, category: c.category, usageGb: r.usage, cost: r.cost });
  }
  return { lines, raw };
}

export async function fetchCurTransfer(cur: CurConfig, w: { start: string; end: string }, opts: { credentials?: AwsCredentialProvider; athena?: AthenaLike; sleep?: (ms: number) => Promise<void> }): Promise<BillResult> {
  const res = await runAthenaQuery(buildCurTransferQuery(cur, w), { workgroup: cur.workgroup, region: cur.region, credentials: opts.credentials, client: opts.athena, sleep: opts.sleep, timeoutMs: 90_000 });
  const i = (n: string) => res.columns.indexOf(n);
  let currency = "USD";
  const rows: RawBillRow[] = res.rows.map((r) => {
    if (r[i("currency")]) currency = r[i("currency")]!;
    return { service: r[i("service")] ?? "", usageType: r[i("usage_type")] ?? "", region: r[i("region")] ?? "", usage: Number(r[i("usage")] ?? 0), cost: Number(r[i("cost")] ?? 0) };
  });
  const { lines, raw } = toBillLines(rows);
  return { summary: { source: "cur", currency, lines, warnings: [], bytesScanned: res.bytesScanned }, raw };
}

export async function fetchCeTransfer(w: { start: string; end: string }, opts: { credentials?: AwsCredentialProvider; ce?: Sender }): Promise<BillResult> {
  const ce = opts.ce ?? new CostExplorerClient(awsConfig(opts.credentials ? { region: "us-east-1", credentials: opts.credentials } : { region: "us-east-1" }));
  const rows: RawBillRow[] = [];
  let currency = "USD";
  let token: string | undefined;
  let pages = 0;
  do {
    const r = await ce.send(
      new GetCostAndUsageCommand({
        TimePeriod: { Start: w.start, End: w.end },
        Granularity: "MONTHLY",
        Metrics: ["UnblendedCost", "UsageQuantity"],
        GroupBy: [
          { Type: "DIMENSION", Key: "SERVICE" },
          { Type: "DIMENSION", Key: "USAGE_TYPE" },
        ],
        NextPageToken: token,
      })
    );
    for (const t of r.ResultsByTime ?? []) {
      for (const g of t.Groups ?? []) {
        const [service, usageType] = g.Keys ?? [];
        if (!service || !usageType || !(/Bytes/.test(usageType) || /NatGateway-Hours$/.test(usageType))) continue;
        const cost = Number(g.Metrics?.UnblendedCost?.Amount ?? 0);
        if (g.Metrics?.UnblendedCost?.Unit) currency = g.Metrics.UnblendedCost.Unit;
        rows.push({ service, usageType, usage: Number(g.Metrics?.UsageQuantity?.Amount ?? 0), cost });
      }
    }
    token = r.NextPageToken;
    pages += 1;
  } while (token && pages < 50);
  // Months are separate result periods: merge identical service × usage type rows.
  const merged = new Map<string, RawBillRow>();
  for (const r of rows) {
    const k = `${r.service}|${r.usageType}`;
    const m = merged.get(k);
    if (m) {
      m.usage += r.usage;
      m.cost += r.cost;
    } else merged.set(k, { ...r });
  }
  const { lines, raw } = toBillLines([...merged.values()]);
  return { summary: { source: "cost-explorer", currency, lines, warnings: [] }, raw };
}
