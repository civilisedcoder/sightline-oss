/**
 * Cost Explorer fallback: daily GetCostAndUsage. Used when CUR 2.0 isn't
 * configured. Cost Explorer groups by at most two dimensions and can't group
 * by resource ID, so virtual tags whose rules (plus the requested group-bys)
 * need more than two inputs, or resource IDs, need CUR.
 *
 * Plan: group by every input the query needs (group-by dimensions and the
 * virtual tag's rule inputs), push plain filters down to Cost Explorer, then
 * evaluate virtual tags and regroup in memory (src/lib/cost-data/attrs.ts).
 */
import { CostExplorerClient, GetCostAndUsageCommand, type Expression, type GroupDefinition } from "@aws-sdk/client-cost-explorer";
import { vtagInputs, type LineAttrs, type VtagCondition } from "@/lib/allocation/virtual-tags";
import type { FilterWhere } from "@/lib/filter-lang/syntax";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { aggregateAttrLines, type AttrLine } from "./attrs";
import { CostQueryError, isAiDimension, type CostDimension, type CostMetric, type CostQuery, type CostRow } from "./types";
import { awsConfig } from "@/lib/aws/endpoint";

type CeDim = "service" | "account" | "region" | "usage_type";
const CE_DIMENSION: Record<CeDim, string> = {
  service: "SERVICE",
  account: "LINKED_ACCOUNT",
  region: "REGION",
  usage_type: "USAGE_TYPE",
};
const CE_METRIC: Record<CostMetric, string> = {
  unblended: "UnblendedCost",
  net_unblended: "NetUnblendedCost",
  amortized: "AmortizedCost",
  net_amortized: "NetAmortizedCost",
};

const NEEDS_CUR = "needs CUR 2.0 billing data. Deploy the CUR stack from the AWS setup guide.";

/** One Cost Explorer group-by input. */
type Input = { kind: "dim"; dim: CeDim } | { kind: "tag"; key: string };
const inputId = (i: Input) => (i.kind === "dim" ? i.dim : `tag:${i.key}`);

export function cePlan(q: CostQuery): Input[] {
  const out = new Map<string, Input>();
  const add = (i: Input) => out.set(inputId(i), i);
  const addDim = (d: CostDimension) => {
    if (d === "vtag") {
      if (!q.vtag) throw new CostQueryError("Virtual tag not found", 404);
      const { dims, tagKeys } = vtagInputs(q.vtag);
      if (dims.has("resource_id")) throw new CostQueryError(`Virtual tag "${q.vtag.key}" uses resource ID rules, which ${NEEDS_CUR}`, 422);
      // provider and AI dimensions are constant on AWS lines (evaluated in memory).
      for (const x of dims) if (x !== "provider" && !isAiDimension(x)) add({ kind: "dim", dim: x as CeDim });
      for (const k of tagKeys) add({ kind: "tag", key: k });
    } else if (d === "tag") add({ kind: "tag", key: q.tagKey! });
    else if (d === "resource_id") throw new CostQueryError(`Grouping or filtering by resource ID ${NEEDS_CUR}`, 422);
    else if (d === "provider" || isAiDimension(d)) throw new CostQueryError(`${d} is resolved before the Cost Explorer request is built`, 500);
    else add({ kind: "dim", dim: d });
  };
  addDim(q.groupBy);
  if (q.groupBy2) addDim(q.groupBy2);
  if (q.filters.vtag?.length) addDim("vtag");
  if (q.filters.resource_id?.length) addDim("resource_id");
  if (q.where?.length) {
    if (q.where.some((g) => g.some((c) => c.dim === "resource_id"))) throw new CostQueryError(`Filtering by resource ID ${NEEDS_CUR}`, 422);
    // Conditions Cost Explorer can't express are evaluated in memory, so their inputs must be group-bys.
    if (!wherePushable(q.where)) {
      for (const g of q.where) for (const c of g) {
          if (c.dim === "tag") add({ kind: "tag", key: c.tagKey! });
          else if (c.dim === "provider" || isAiDimension(c.dim)) throw new CostQueryError(`${c.dim} is resolved before the Cost Explorer request is built`, 500);
          else add({ kind: "dim", dim: c.dim as CeDim });
        }
    }
  }
  if (out.size > 2) {
    throw new CostQueryError(`This view needs ${out.size} inputs (${[...out.keys()].join(", ")}); Cost Explorer can group by two. It ${NEEDS_CUR}`, 422);
  }
  return [...out.values()];
}

/**
 * Cost Explorer filter expressions support exact matches (Dimensions / Tags
 * with EQUALS, Tags ABSENT for untagged) combined with And / Or / Not.
 * Patterns (LIKE) and empty non-tag values are not expressible.
 */
export function wherePushable(where: FilterWhere): boolean {
  return where.every((g) => g.every((c) => (c.op === "in" || c.op === "not_in") && (c.dim === "tag" || !c.values.includes(""))));
}

function ceCondition(c: VtagCondition): Expression {
  let e: Expression;
  if (c.dim === "tag") {
    const vals = c.values.filter((v) => v !== "");
    const parts: Expression[] = [];
    if (c.values.includes("")) parts.push({ Tags: { Key: c.tagKey!, MatchOptions: ["ABSENT"] } });
    if (vals.length) parts.push({ Tags: { Key: c.tagKey!, Values: vals, MatchOptions: ["EQUALS"] } });
    e = parts.length === 1 ? parts[0]! : { Or: parts };
  } else {
    e = { Dimensions: { Key: CE_DIMENSION[c.dim as CeDim] as never, Values: c.values, MatchOptions: ["EQUALS"] } };
  }
  return c.op === "not_in" ? { Not: e } : e;
}

/** OR of AND groups → one Cost Explorer Expression (And / Or need two or more operands). */
export function ceWhereExpression(where: FilterWhere): Expression | undefined {
  const groups = where.map((g) => {
    const parts = g.map(ceCondition);
    return parts.length === 1 ? parts[0]! : { And: parts };
  });
  if (!groups.length) return undefined;
  return groups.length === 1 ? groups[0] : { Or: groups };
}

export function buildCeRequest(q: CostQuery): {
  TimePeriod: { Start: string; End: string };
  Granularity: "DAILY";
  Metrics: string[];
  GroupBy: GroupDefinition[];
  Filter?: Expression;
} {
  const plan = cePlan(q);
  const GroupBy: GroupDefinition[] = plan.map((i) => (i.kind === "tag" ? { Type: "TAG", Key: i.key } : { Type: "DIMENSION", Key: CE_DIMENSION[i.dim] }));
  const exprs: Expression[] = [];
  for (const [dim, values] of Object.entries(q.filters) as [CostDimension, string[]][]) {
    if (!values?.length || dim === "vtag") continue; // virtual tags are evaluated in memory
    if (dim === "provider" || isAiDimension(dim)) throw new CostQueryError(`${dim} is resolved before the Cost Explorer request is built`, 500);
    exprs.push(
      dim === "tag"
        ? { Tags: { Key: q.tagKey!, Values: values, MatchOptions: ["EQUALS"] } }
        : { Dimensions: { Key: CE_DIMENSION[dim as CeDim] as never, Values: values, MatchOptions: ["EQUALS"] } }
    );
  }
  if (q.where?.length && wherePushable(q.where)) {
    const w = ceWhereExpression(q.where);
    if (w) exprs.push(w);
  }
  return {
    TimePeriod: { Start: q.start, End: q.end },
    Granularity: "DAILY",
    Metrics: [CE_METRIC[q.metric]],
    GroupBy,
    ...(exprs.length === 1 ? { Filter: exprs[0] } : exprs.length > 1 ? { Filter: { And: exprs } } : {}),
  };
}

/** CE returns tag groups as "key$value"; an empty value means untagged. */
function tagValue(key: string): string {
  const i = key.indexOf("$");
  return i >= 0 ? key.slice(i + 1) : key;
}

function toAttrs(plan: Input[], date: string, keys: string[]): LineAttrs {
  const a: LineAttrs = { date, tags: {} };
  plan.forEach((inp, i) => {
    const k = keys[i] ?? "";
    if (inp.kind === "tag") a.tags[inp.key] = tagValue(k);
    else a[inp.dim] = k;
  });
  return a;
}

export async function queryCostExplorer(
  q: CostQuery,
  opts: { credentials?: AwsCredentialProvider; client?: CeLike; maxPages?: number }
): Promise<{ rows: CostRow[]; currency: string }> {
  const client: CeLike =
    opts.client ?? new CostExplorerClient(awsConfig(opts.credentials ? { region: "us-east-1", credentials: opts.credentials } : { region: "us-east-1" }));
  const req = buildCeRequest(q);
  const plan = cePlan(q);
  const metric = req.Metrics[0]!;
  const lines: AttrLine[] = [];
  let currency = "USD";
  let token: string | undefined;
  let pages = 0;
  do {
    const out = (await client.send(new GetCostAndUsageCommand({ ...req, Metrics: req.Metrics, NextPageToken: token } as never))) as {
      ResultsByTime?: { TimePeriod?: { Start?: string }; Groups?: { Keys?: string[]; Metrics?: Record<string, { Amount?: string; Unit?: string }> }[] }[];
      NextPageToken?: string;
    };
    for (const day of out.ResultsByTime ?? []) {
      const date = day.TimePeriod?.Start ?? "";
      for (const g of day.Groups ?? []) {
        const m = g.Metrics?.[metric];
        const cost = Number.parseFloat(m?.Amount ?? "0");
        if (m?.Unit) currency = m.Unit;
        if (Number.isFinite(cost) && cost !== 0) lines.push({ attrs: toAttrs(plan, date, g.Keys ?? []), cost });
      }
    }
    token = out.NextPageToken;
    pages += 1;
  } while (token && pages < (opts.maxPages ?? 20));
  // Plain filters were applied by Cost Explorer; only virtual tag filters (and an
  // expression Cost Explorer can't express) remain.
  return { rows: aggregateAttrLines(q, lines, ["vtag"], { where: !(q.where?.length && wherePushable(q.where)) }), currency };
}

export interface CeLike {
  send(cmd: unknown): Promise<unknown>;
}
