/**
 * Server glue: virtual tag previews and showback over live cost data
 * (CUR 2.0 via Athena, else Cost Explorer, else demo fixtures).
 */
import { queryCosts, type CostExplorerDeps } from "@/lib/cost-data/explorer";
import { CostQueryError, type CostMetric, type CostQuery, type CostQueryResult } from "@/lib/cost-data/types";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { costContext } from "@/lib/cost-data/service";
import { getScanStore } from "@/lib/store";
import { getPolicy, getVirtualTag } from "./store";
import { computeShowback, type ShowbackResult } from "./showback";
import { NOT_YET, parseVirtualTag, ruleProbe, type VirtualTag } from "./virtual-tags";

/** Internal queries keep every group (no "Other" folding). */
const ALL_GROUPS = 100_000;

export type QueryRunner = (q: CostQuery) => Promise<CostQueryResult>;
export const runnerFor = (deps: CostExplorerDeps): QueryRunner => (q) => queryCosts(q, deps);

/**
 * Live runner for API routes: CUR / Cost Explorer with the AWS module's
 * credentials plus imported custom providers and AI spend, or demo fixtures.
 * `awsOnly` leaves custom providers and AI spend out (AWS bill reconciliation).
 */
export async function liveRunner(demo: boolean, opts: { awsOnly?: boolean } = {}): Promise<QueryRunner> {
  const ctx = await costContext(getScanStore(), demo);
  if (opts.awsOnly && !demo) {
    const { custom: _custom, ai: _ai, ...aws } = ctx.deps as CostExplorerDeps;
    void _custom;
    void _ai;
    return runnerFor(aws);
  }
  return runnerFor(ctx.deps);
}

export interface PreviewResult {
  start: string;
  end: string;
  currency: string;
  source: CostQueryResult["source"];
  total: number;
  values: { value: string; cost: number; share: number }[];
  rules: { id: string; value: string; cost: number }[];
  /** Cost no rule matched (lands in the default value). */
  unmatched: number;
  beforeRules: number;
  warnings: string[];
}

/** Preview a draft (unsaved) virtual tag: cost per value and per rule over a range. */
export async function previewVirtualTag(raw: unknown, range: { start: string; end: string; metric?: CostMetric }, run: QueryRunner, by = "preview"): Promise<PreviewResult> {
  const draft = parseVirtualTag(raw, by);
  const probe = ruleProbe(draft);
  const res = await run({ start: range.start, end: range.end, groupBy: "vtag", vtagId: draft.id, vtag: probe, filters: {}, metric: range.metric ?? "unblended", limit: ALL_GROUPS });
  const perGroup = new Map(res.groups.map((g) => [g.group, g.total]));
  const rules = draft.rules.map((r) => ({ id: r.id, value: r.value, cost: round(perGroup.get(`rule:${r.id}`) ?? 0) }));
  const unmatched = round(perGroup.get("rule:none") ?? 0);
  const beforeRules = round(perGroup.get(NOT_YET) ?? 0);
  const byValue = new Map<string, number>();
  for (const r of rules) byValue.set(r.value, (byValue.get(r.value) ?? 0) + r.cost);
  if (unmatched) byValue.set(draft.defaultValue, (byValue.get(draft.defaultValue) ?? 0) + unmatched);
  if (beforeRules) byValue.set(NOT_YET, beforeRules);
  const total = round(res.total);
  const values = [...byValue.entries()].map(([value, cost]) => ({ value, cost: round(cost), share: total ? round(cost / total) : 0 })).sort((a, b) => b.cost - a.cost);
  return { start: range.start, end: range.end, currency: res.currency, source: res.source, total, values, rules, unmatched, beforeRules, warnings: res.warnings };
}

export async function costByVtagValue(vt: VirtualTag, range: { start: string; end: string; metric?: CostMetric }, run: QueryRunner) {
  const res = await run({ start: range.start, end: range.end, groupBy: "vtag", vtagId: vt.id, vtag: vt, filters: {}, metric: range.metric ?? "unblended", limit: ALL_GROUPS });
  return { res, byValue: new Map(res.groups.map((g) => [g.group, g.total])) };
}

export async function runShowback(policyId: string, range: { start: string; end: string; metric?: CostMetric }, run: QueryRunner, store: PlatformStore = getPlatformStore()): Promise<ShowbackResult & { source: string; warnings: string[]; vtagKey: string }> {
  const policy = await getPolicy(policyId, store);
  if (!policy) throw new CostQueryError("Allocation policy not found", 404);
  const vt = await getVirtualTag(policy.vtagId, store);
  if (!vt) throw new CostQueryError("The policy's virtual tag was deleted", 404);
  const { res, byValue } = await costByVtagValue(vt, range, run);
  return { ...computeShowback(policy, byValue, { start: range.start, end: range.end, currency: res.currency }), source: res.source, warnings: res.warnings, vtagKey: vt.key };
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
