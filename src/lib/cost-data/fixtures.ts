/**
 * Fixture CUR 2.0 line items (demo + tests). Shapes mirror the CUR 2.0
 * columns Sightline reads; ids are the documentation account 123456789012.
 */
import type { LineAttrs } from "@/lib/allocation/virtual-tags";
import { aggregateAttrLines } from "./attrs";
import type { CostMetric, CostQuery, CostRow } from "./types";

export interface FixtureCurLine {
  billing_period: string;
  line_item_usage_start_date: string; // YYYY-MM-DD 00:00:00
  line_item_product_code: string;
  line_item_usage_account_id: string;
  product_region_code: string;
  line_item_usage_type: string;
  line_item_resource_id: string;
  line_item_unblended_cost: number;
  line_item_net_unblended_cost: number;
  line_item_currency_code: string;
  resource_tags: Record<string, string>;
}

const BASE: Omit<FixtureCurLine, "billing_period" | "line_item_usage_start_date" | "line_item_unblended_cost" | "line_item_net_unblended_cost">[] = [
  { line_item_product_code: "AmazonEC2", line_item_usage_account_id: "123456789012", product_region_code: "eu-west-2", line_item_usage_type: "EUW2-BoxUsage:m5.large", line_item_resource_id: "i-0abc1234def567890", line_item_currency_code: "USD", resource_tags: { user_team: "payments", user_env: "prod" } },
  { line_item_product_code: "AmazonEC2", line_item_usage_account_id: "123456789012", product_region_code: "eu-west-2", line_item_usage_type: "EUW2-EBS:VolumeUsage.gp2", line_item_resource_id: "vol-0fixture000000001", line_item_currency_code: "USD", resource_tags: { user_team: "payments" } },
  { line_item_product_code: "AmazonRDS", line_item_usage_account_id: "123456789012", product_region_code: "eu-west-2", line_item_usage_type: "EUW2-InstanceUsage:db.t3.medium", line_item_resource_id: "arn:aws:rds:eu-west-2:123456789012:db:orders", line_item_currency_code: "USD", resource_tags: { user_team: "orders", user_env: "prod" } },
  { line_item_product_code: "AmazonS3", line_item_usage_account_id: "123456789012", product_region_code: "us-east-1", line_item_usage_type: "TimedStorage-ByteHrs", line_item_resource_id: "sightline-demo-assets", line_item_currency_code: "USD", resource_tags: {} },
  { line_item_product_code: "AmazonVPC", line_item_usage_account_id: "210987654321", product_region_code: "eu-west-1", line_item_usage_type: "EU-NatGateway-Hours", line_item_resource_id: "nat-0fixture0000000001", line_item_currency_code: "USD", resource_tags: { user_team: "platform" } },
  { line_item_product_code: "AmazonBedrock", line_item_usage_account_id: "210987654321", product_region_code: "us-east-1", line_item_usage_type: "USE1-ModelInvocation-InputTokens", line_item_resource_id: "", line_item_currency_code: "USD", resource_tags: { user_team: "ml" } },
];
const DAILY = [3.84, 0.42, 1.63, 0.29, 1.08, 0.77];

/** Deterministic daily lines for every day in [start, end). */
export function fixtureCurLines(start: string, end: string): FixtureCurLine[] {
  const out: FixtureCurLine[] = [];
  for (let t = Date.parse(`${start}T00:00:00Z`), i = 0; t < Date.parse(`${end}T00:00:00Z`); t += 86_400_000, i++) {
    const day = new Date(t).toISOString().slice(0, 10);
    BASE.forEach((b, j) => {
      const wobble = 1 + (((i * 7 + j * 3) % 11) - 5) / 50; // ±10%, deterministic
      const cost = Math.round(DAILY[j]! * wobble * 1e4) / 1e4;
      out.push({ ...b, billing_period: day.slice(0, 7), line_item_usage_start_date: `${day} 00:00:00`, line_item_unblended_cost: cost, line_item_net_unblended_cost: Math.round(cost * 0.95 * 1e4) / 1e4 });
    });
  }
  return out;
}

/** Raw tag key → value (fixture lines store CUR 2.0 "user_<key>" map keys). */
function fixtureTags(l: FixtureCurLine): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(l.resource_tags)) out[k.replace(/^user_/, "")] = v;
  return out;
}

export function fixtureAttrs(l: FixtureCurLine): LineAttrs {
  return {
    date: l.line_item_usage_start_date.slice(0, 10),
    service: l.line_item_product_code,
    account: l.line_item_usage_account_id,
    region: l.product_region_code,
    usage_type: l.line_item_usage_type,
    resource_id: l.line_item_resource_id,
    tags: fixtureTags(l),
  };
}

/**
 * Fixture cost per metric. Amortized: EC2 instance and RDS usage is treated
 * as Savings Plan / RI covered (effective cost 72% of on-demand); net
 * variants apply the fixture's 5% discount.
 */
export function fixtureCost(l: FixtureCurLine, metric: CostMetric): number {
  const covered = /BoxUsage|InstanceUsage/.test(l.line_item_usage_type) ? 0.72 : 1;
  const r = (n: number) => Math.round(n * 1e4) / 1e4;
  if (metric === "unblended") return l.line_item_unblended_cost;
  if (metric === "net_unblended") return l.line_item_net_unblended_cost;
  if (metric === "amortized") return r(l.line_item_unblended_cost * covered);
  return r(l.line_item_net_unblended_cost * covered);
}

/**
 * Demo incidents layered on the baseline lines (anomaly + budget demos):
 * a NAT data-processing surge and a new GPU instance, both near the end.
 */
export function fixtureIncidentLines(start: string, end: string): FixtureCurLine[] {
  const last = new Date(Date.parse(`${end}T00:00:00Z`) - 86_400_000);
  const day = (back: number) => new Date(last.getTime() - back * 86_400_000).toISOString().slice(0, 10);
  const mk = (d: string, over: Partial<FixtureCurLine>, cost: number): FixtureCurLine => ({
    ...BASE[0]!,
    ...over,
    billing_period: d.slice(0, 7),
    line_item_usage_start_date: `${d} 00:00:00`,
    line_item_unblended_cost: cost,
    line_item_net_unblended_cost: Math.round(cost * 0.95 * 1e4) / 1e4,
  });
  const out: FixtureCurLine[] = [];
  for (const back of [2, 1]) {
    out.push(mk(day(back), { ...BASE[4]!, line_item_usage_type: "EU-NatGateway-Bytes" }, back === 2 ? 38.4 : 29.75));
  }
  for (const back of [1, 0]) {
    out.push(mk(day(back), { line_item_usage_type: "EUW2-BoxUsage:g5.2xlarge", line_item_resource_id: "i-0demo0gpu00000001", resource_tags: { user_team: "ml", user_env: "dev" } }, 29.18));
  }
  return [...fixtureCurLines(start, end), ...out.filter((l) => l.line_item_usage_start_date.slice(0, 10) >= start)];
}

/** In-memory evaluation with the same semantics as buildCurCostQuery. */
export function evaluateFixtureQuery(q: CostQuery, lines = fixtureCurLines(q.start, q.end)): CostRow[] {
  return aggregateAttrLines(q, lines.map((l) => ({ attrs: fixtureAttrs(l), cost: fixtureCost(l, q.metric) })));
}
