/**
 * Parameterised SQL for the CUR 2.0 table in Athena.
 *
 * Only identifiers from the allow-lists below are ever interpolated; every
 * user-supplied value (dates, filter values, tag key) is a positional `?`
 * bound through Athena ExecutionParameters. Database/table names come from
 * deployment config and are validated against a strict identifier pattern.
 */
import { globToRegex, NOT_YET, type VirtualTag, type VtagCondition, type VtagDim } from "@/lib/allocation/virtual-tags";
import { AWS_PROVIDER, CostQueryError, isAiDimension, type BillingDimension, type CostDimension, type CostMetric, type CostQuery } from "./types";

/** CUR 2.0 column per dimension (tag handled via resource_tags map, vtag via rules). */
export const CUR_DIMENSION_COLUMN: Record<Exclude<BillingDimension, "tag">, string> = {
  service: "line_item_product_code",
  account: "line_item_usage_account_id",
  region: "product_region_code",
  usage_type: "line_item_usage_type",
  resource_id: "line_item_resource_id",
};

const SP_RI_AMORTIZED = `CASE line_item_line_item_type
    WHEN 'SavingsPlanCoveredUsage' THEN savings_plan_savings_plan_effective_cost
    WHEN 'SavingsPlanRecurringFee' THEN savings_plan_total_commitment_to_date - savings_plan_used_commitment
    WHEN 'SavingsPlanNegation' THEN 0
    WHEN 'SavingsPlanUpfrontFee' THEN 0
    WHEN 'DiscountedUsage' THEN reservation_effective_cost
    WHEN 'RIFee' THEN reservation_unused_amortized_upfront_fee_for_billing_period + reservation_unused_recurring_fee
    WHEN 'Fee' THEN (CASE WHEN COALESCE(reservation_reservation_a_r_n, '') <> '' THEN 0 ELSE line_item_unblended_cost END)
    ELSE line_item_unblended_cost END`;

/** Cloud Intelligence Dashboards net amortized definition (net columns, falling back to gross). */
const SP_RI_NET_AMORTIZED = `CASE line_item_line_item_type
    WHEN 'SavingsPlanCoveredUsage' THEN COALESCE(savings_plan_net_savings_plan_effective_cost, savings_plan_savings_plan_effective_cost)
    WHEN 'SavingsPlanRecurringFee' THEN (savings_plan_total_commitment_to_date - savings_plan_used_commitment) * COALESCE(COALESCE(savings_plan_net_amortized_upfront_commitment_for_billing_period, savings_plan_amortized_upfront_commitment_for_billing_period) / NULLIF(savings_plan_amortized_upfront_commitment_for_billing_period, 0), 1)
    WHEN 'SavingsPlanNegation' THEN 0
    WHEN 'SavingsPlanUpfrontFee' THEN 0
    WHEN 'DiscountedUsage' THEN COALESCE(reservation_net_effective_cost, reservation_effective_cost)
    WHEN 'RIFee' THEN COALESCE(reservation_net_unused_amortized_upfront_fee_for_billing_period + reservation_net_unused_recurring_fee, reservation_unused_amortized_upfront_fee_for_billing_period + reservation_unused_recurring_fee)
    WHEN 'Fee' THEN (CASE WHEN COALESCE(reservation_reservation_a_r_n, '') <> '' THEN 0 ELSE COALESCE(line_item_net_unblended_cost, line_item_unblended_cost) END)
    ELSE COALESCE(line_item_net_unblended_cost, line_item_unblended_cost) END`;

export const CUR_METRIC_COLUMN: Record<CostMetric, string> = {
  unblended: "line_item_unblended_cost",
  net_unblended: "line_item_net_unblended_cost",
  amortized: SP_RI_AMORTIZED,
  net_amortized: SP_RI_NET_AMORTIZED,
};

/** Glue/Athena identifiers we accept from config: lower-case, digits, underscore. */
export const ATHENA_IDENT_RE = /^[a-z_][a-z0-9_]{0,127}$/;

export interface CurTableRef {
  database: string;
  table: string;
}

export interface BuiltQuery {
  sql: string;
  /** Positional parameters, already rendered as Athena literals. */
  parameters: string[];
}

/** Render a string as an Athena (Trino) SQL string literal for ExecutionParameters. */
export function sqlStringLiteral(v: string): string {
  return `'${v.replace(/'/g, "''")}'`;
}

/** CUR 2.0 stores user tags as resource_tags['user_<key>'] (cost-allocation tag keys normalised). */
export function curTagMapKey(tagKey: string): string {
  return `user_${tagKey.replace(/[^A-Za-z0-9]/g, "_")}`;
}

/** SQL fragment plus the parameters it consumes, in order of appearance. */
interface Frag {
  sql: string;
  params: string[];
}

function billingExpr(dim: VtagDim | BillingDimension, tagKey?: string): Frag {
  // CUR lines are all AWS and carry no AI spend attributes (see LineAttrs).
  if (dim === "provider") return { sql: sqlStringLiteral(AWS_PROVIDER), params: [] };
  if (isAiDimension(dim)) return { sql: "''", params: [] };
  if (dim === "tag") return { sql: "COALESCE(element_at(resource_tags, ?), '')", params: [sqlStringLiteral(curTagMapKey(tagKey!))] };
  return { sql: `COALESCE(${CUR_DIMENSION_COLUMN[dim]}, '')`, params: [] };
}

export function conditionSql(c: VtagCondition): Frag {
  const col = billingExpr(c.dim, c.tagKey);
  const lits = c.values.map(sqlStringLiteral);
  if (c.op === "glob" || c.op === "not_glob") {
    const parts = c.values.map(() => `regexp_like(${col.sql}, ?)`);
    const params: string[] = [];
    for (const v of c.values) params.push(...col.params, sqlStringLiteral(globToRegex(v)));
    return { sql: `${c.op === "not_glob" ? "NOT " : ""}(${parts.join(" OR ")})`, params };
  }
  return { sql: `${col.sql} ${c.op === "in" ? "IN" : "NOT IN"} (${c.values.map(() => "?").join(", ")})`, params: [...col.params, ...lits] };
}

/** Virtual tag → CASE expression. First matching rule wins (same as evaluateVirtualTag). */
export function vtagCaseSql(vt: VirtualTag): Frag {
  const parts: string[] = ["CASE"];
  const params: string[] = [];
  if (!vt.backfill && vt.effectiveFrom) {
    parts.push("WHEN line_item_usage_start_date < CAST(? AS TIMESTAMP) THEN ?");
    params.push(sqlStringLiteral(`${vt.effectiveFrom} 00:00:00`), sqlStringLiteral(NOT_YET));
  }
  for (const r of vt.rules) {
    const conds = r.conditions.map(conditionSql);
    parts.push(`WHEN ${conds.map((c) => `(${c.sql})`).join(" AND ")} THEN ?`);
    for (const c of conds) params.push(...c.params);
    params.push(sqlStringLiteral(r.value));
  }
  parts.push("ELSE ? END");
  params.push(sqlStringLiteral(vt.defaultValue));
  return { sql: parts.join(" "), params };
}

function dimFrag(dim: CostDimension, q: CostQuery): Frag {
  if (dim === "vtag") {
    if (!q.vtag) throw new CostQueryError("Virtual tag not found", 404);
    return vtagCaseSql(q.vtag);
  }
  if (dim === "tag") return { sql: "element_at(resource_tags, ?)", params: [sqlStringLiteral(curTagMapKey(q.tagKey!))] };
  // queryCosts strips "provider" before building SQL; never interpolate an unknown dimension.
  if (dim === "provider" || isAiDimension(dim)) throw new CostQueryError(`${dim} is resolved before the CUR query is built`, 500);
  return { sql: CUR_DIMENSION_COLUMN[dim], params: [] };
}

/** Billing periods (YYYY-MM) the range touches, for partition pruning. */
export function billingPeriods(start: string, end: string): string[] {
  const out: string[] = [];
  const d = new Date(`${start.slice(0, 7)}-01T00:00:00Z`);
  const last = new Date(Date.parse(`${end}T00:00:00Z`) - 1);
  while (d <= last) {
    out.push(d.toISOString().slice(0, 7));
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return out;
}

/** Query string size guard (Athena allows 256 KB; stay well under). */
export const MAX_SQL_CHARS = 200_000;

export function buildCurCostQuery(q: CostQuery, ref: CurTableRef): BuiltQuery {
  if (!ATHENA_IDENT_RE.test(ref.database) || !ATHENA_IDENT_RE.test(ref.table)) {
    throw new Error("CUR database/table name is not a valid identifier");
  }
  const params: string[] = [];
  const metric = CUR_METRIC_COLUMN[q.metric];

  const dims = [q.groupBy, ...(q.groupBy2 ? [q.groupBy2] : [])];
  const selects = dims.map((d, i) => {
    const f = dimFrag(d, q);
    params.push(...f.params);
    return `  COALESCE(NULLIF(${f.sql}, ''), '(none)') AS grp${i ? i + 1 : ""},`;
  });

  const where: string[] = [];
  const periods = billingPeriods(q.start, q.end);
  where.push(`billing_period IN (${periods.map(() => "?").join(", ")})`);
  params.push(...periods.map(sqlStringLiteral));
  where.push("line_item_usage_start_date >= CAST(? AS TIMESTAMP)");
  params.push(sqlStringLiteral(`${q.start} 00:00:00`));
  where.push("line_item_usage_start_date < CAST(? AS TIMESTAMP)");
  params.push(sqlStringLiteral(`${q.end} 00:00:00`));

  for (const [dim, values] of Object.entries(q.filters) as [CostDimension, string[]][]) {
    if (!values?.length) continue;
    const f = dimFrag(dim, q);
    where.push(`${f.sql} IN (${values.map(() => "?").join(", ")})`);
    params.push(...f.params, ...values.map(sqlStringLiteral));
  }

  // Filter expression: OR of AND groups of the same conditions virtual tags use (all values bound).
  if (q.where?.length) {
    const groups = q.where.map((g) => {
      const frags = g.map(conditionSql);
      for (const f of frags) params.push(...f.params);
      return frags.length ? `(${frags.map((f) => f.sql).join(" AND ")})` : "TRUE";
    });
    where.push(`(${groups.join(" OR ")})`);
  }

  // GROUP BY ordinal positions so CASE/tag parameters aren't repeated.
  const n = dims.length;
  const sql = [
    `SELECT date_format(line_item_usage_start_date, '%Y-%m-%d') AS usage_date,`,
    ...selects,
    `  SUM(${metric}) AS cost,`,
    `  arbitrary(line_item_currency_code) AS currency`,
    `FROM "${ref.database}"."${ref.table}"`,
    `WHERE ${where.join("\n  AND ")}`,
    `GROUP BY ${Array.from({ length: n + 1 }, (_, i) => i + 1).join(", ")}`,
    `ORDER BY 1, ${n + 2} DESC`,
  ].join("\n");
  if (sql.length > MAX_SQL_CHARS) throw new CostQueryError("This virtual tag has too many rules for one Athena query; simplify or split it.", 422);
  return { sql, parameters: params };
}

/** Cheap existence probe used by setup ("can Sightline read the CUR table?"). */
export function buildCurProbeQuery(ref: CurTableRef): BuiltQuery {
  if (!ATHENA_IDENT_RE.test(ref.database) || !ATHENA_IDENT_RE.test(ref.table)) {
    throw new Error("CUR database/table name is not a valid identifier");
  }
  return {
    sql: `SELECT billing_period, count(*) AS line_items FROM "${ref.database}"."${ref.table}" GROUP BY 1 ORDER BY 1 DESC LIMIT 3`,
    parameters: [],
  };
}
