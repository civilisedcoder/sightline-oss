/**
 * Cost explorer orchestration: CUR 2.0 via Athena when configured, else Cost
 * Explorer, else (demo only) fixtures. Deterministic: no AI touches numbers.
 */
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { isAccessDenied } from "@/lib/scan-engine/aws-client";
import { shapeResult } from "./aggregate";
import { runAthenaQuery, type AthenaLike } from "./athena";
import type { CurConfig } from "./config";
import { queryCostExplorer, type CeLike } from "./cost-explorer-source";
import { buildCurCostQuery } from "./cur-sql";
import { evaluateFixtureQuery } from "./fixtures";
import { aggregateAttrLines, lineMatches } from "./attrs";
import { AWS_PROVIDER, CostQueryError, GROUP_SEP, isAiDimension, type CostDimension, type CostQuery, type CostQueryResult, type CostRow, type CostSource } from "./types";
import { splitGroup } from "./aggregate";
import type { CustomCostSource } from "@/lib/custom-providers/source";
import type { AiCostLine, AiCostLoad, AiCostSource } from "./ai-source";
import { conditionMatches, type LineAttrs } from "@/lib/allocation/virtual-tags";
import type { FilterWhere } from "@/lib/filter-lang/syntax";

export interface CostExplorerDeps {
  cur?: CurConfig;
  credentials?: AwsCredentialProvider;
  demo?: boolean;
  /** Demo only: fixture lines to evaluate (defaults to the baseline fixture). */
  fixtureLines?: (start: string, end: string) => import("./fixtures").FixtureCurLine[];
  athena?: AthenaLike;
  ce?: CeLike;
  athenaSleep?: (ms: number) => Promise<void>;
  /** Imported custom providers (FOCUS CSV) to include alongside AWS. Omitted: AWS only. */
  custom?: CustomCostSource;
  /** Reconciled LLM / AI spend (ee/lib/llm-usage/cost-source.ts). Omitted: no AI spend. */
  ai?: AiCostSource;
}

/** Parse Athena rows (usage_date, grp[, grp2], cost, currency) into CostRows. */
export function parseCurRows(rows: (string | null)[][], groupCount: 1 | 2 = 1): { rows: CostRow[]; currency: string } {
  const out: CostRow[] = [];
  const currencies = new Set<string>();
  for (const r of rows) {
    const date = r[0];
    const group = groupCount === 2 ? `${r[1] ?? "(none)"}${GROUP_SEP}${r[2] ?? "(none)"}` : r[1];
    const cost = r[groupCount + 1];
    const currency = r[groupCount + 2];
    const n = Number.parseFloat(cost ?? "");
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(n)) continue;
    if (currency) currencies.add(currency);
    if (n !== 0) out.push({ date, group: group ?? "(none)", cost: n });
  }
  return { rows: out, currency: currencies.size === 1 ? [...currencies][0]! : currencies.size ? "MIXED" : "USD" };
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface AwsRaw {
  source: Exclude<CostSource, "custom" | "ai">;
  rows: CostRow[];
  currency: string;
  warnings: string[];
  bytesScanned?: number;
}

/** Dimensions AWS lines don't carry as billing columns: constant on every AWS line. */
const isVirtualDim = (d: CostDimension) => d === "provider" || isAiDimension(d);
const awsConstant = (d: CostDimension) => (d === "provider" ? AWS_PROVIDER : "(none)");

/**
 * The AWS part of a query, with the "provider" and AI dimensions removed: a
 * provider filter is answered by skipping or running the AWS query, an AI
 * dimension filter skips it (AWS lines have no AI attributes), and grouping
 * by either becomes a constant label ("AWS", "(none)") applied by relabelAws.
 */
export function awsQueryOf(q: CostQuery): CostQuery {
  const filters = { ...q.filters };
  for (const d of Object.keys(filters) as CostDimension[]) if (isVirtualDim(d)) delete filters[d];
  const physical = [q.groupBy, ...(q.groupBy2 ? [q.groupBy2] : [])].filter((d) => !isVirtualDim(d));
  const { groupBy2: _drop, where: _where, ...rest } = q;
  void _drop;
  void _where;
  const where = awsWhereOf(q.where);
  if (where === false) throw new CostQueryError("internal: the filter excludes every AWS line", 500);
  return { ...rest, groupBy: physical[0] ?? "service", ...(physical[1] ? { groupBy2: physical[1] } : {}), filters, ...(where ? { where } : {}) };
}

/**
 * Partially evaluate a filter expression for AWS lines: provider is "AWS" and
 * AI dimensions are empty on every AWS line, so those conditions are decided
 * here. false: no AWS line can match (skip the AWS query). undefined: every
 * AWS line passes the expression.
 */
export function awsWhereOf(where: FilterWhere | undefined): FilterWhere | undefined | false {
  if (!where?.length) return undefined;
  const AWS_LINE: LineAttrs = { date: "", tags: {} };
  const out: FilterWhere = [];
  for (const group of where) {
    const kept: FilterWhere[number] = [];
    let possible = true;
    for (const c of group) {
      if (!isVirtualDim(c.dim as CostDimension)) kept.push(c);
      else if (!conditionMatches(c, AWS_LINE)) possible = false;
    }
    if (!possible) continue;
    if (!kept.length) return undefined;
    out.push(kept);
  }
  return out.length ? out : false;
}

export function relabelAws(q: CostQuery, rows: CostRow[]): CostRow[] {
  const dims = [q.groupBy, ...(q.groupBy2 ? [q.groupBy2] : [])];
  if (!dims.some(isVirtualDim)) return rows;
  const physical = dims.filter((d) => !isVirtualDim(d)).length;
  return rows.map((r) => {
    const parts = physical === 2 ? splitGroup(r.group) : [r.group];
    let i = 0;
    return { ...r, group: dims.map((d) => (isVirtualDim(d) ? awsConstant(d) : parts[i++] ?? "(none)")).join(GROUP_SEP) };
  });
}

async function queryAws(q: CostQuery, deps: CostExplorerDeps): Promise<AwsRaw> {
  const warnings: string[] = [];
  if (deps.cur) {
    try {
      const built = buildCurCostQuery(q, deps.cur);
      const res = await runAthenaQuery(built, {
        workgroup: deps.cur.workgroup,
        region: deps.cur.region,
        credentials: deps.credentials,
        client: deps.athena,
        sleep: deps.athenaSleep,
      });
      const parsed = parseCurRows(res.rows, q.groupBy2 ? 2 : 1);
      if (parsed.currency === "MIXED") warnings.push("CUR rows contain more than one currency; totals mix currencies.");
      return { source: "cur", rows: parsed.rows, currency: parsed.currency, warnings, bytesScanned: res.bytesScanned };
    } catch (err) {
      if (err instanceof CostQueryError) throw err;
      warnings.push(
        isAccessDenied(err)
          ? "CUR query was denied: check the Sightline role has the CUR read policy. Showing Cost Explorer instead."
          : `CUR query failed (${msg(err).slice(0, 200)}). Showing Cost Explorer instead.`
      );
    }
  }
  try {
    const ce = await queryCostExplorer(q, { credentials: deps.credentials, client: deps.ce });
    if (!deps.cur) warnings.push("Using Cost Explorer. Deploy CUR 2.0 for resource-level detail, longer history and no per-request API fees.");
    return { source: "cost-explorer", rows: ce.rows, currency: ce.currency, warnings };
  } catch (err) {
    if (err instanceof CostQueryError) throw err;
    if (isNoCredentials(err)) throw new CostQueryError(NO_AWS, 409);
    throw new CostQueryError(
      isAccessDenied(err)
        ? "Cost Explorer access was denied. Grant ce:GetCostAndUsage to the Sightline role, or deploy CUR 2.0."
        : `Cost data is unavailable: ${msg(err).slice(0, 200)}`,
      502
    );
  }
}

const NO_AWS = "No AWS account is connected yet. Connect one under AWS → Connect (or run Sightline with an IAM role) to see cost data.";
const r2 = (n: number) => Math.round(n * 100) / 100;

const AI_WARNING_PREFIX = "AI spend";

/** Load AI spend for the range; a failure never fails the whole query. */
async function loadAi(q: CostQuery, deps: CostExplorerDeps, warnings: string[]): Promise<AiCostLoad | undefined> {
  if (!deps.ai) return undefined;
  try {
    const ai = await deps.ai.load(q.start, q.end);
    if (!ai.connected) return undefined;
    for (const s of ai.sources) if (!s.ok) warnings.push(`${AI_WARNING_PREFIX}: LLM source "${s.name}" (${s.provider}) failed and is not included: ${s.error ?? "error"}`);
    if (ai.bedrockExcluded > 0) {
      warnings.push(
        `${AI_WARNING_PREFIX}: Bedrock usage seen through a gateway or telemetry (USD ${r2(ai.bedrockExcluded).toFixed(2)}) is not added. Bedrock is already on the AWS bill (service AmazonBedrock), so it is counted once from CUR / Cost Explorer.`
      );
    }
    return ai;
  } catch (err) {
    warnings.push(`${AI_WARNING_PREFIX} is unavailable for this view: ${msg(err).slice(0, 200)}`);
    return undefined;
  }
}

/**
 * Daily cost for a query: AWS (CUR 2.0, else Cost Explorer, else demo
 * fixtures) plus imported custom providers when deps.custom is set, plus
 * reconciled AI spend (LLM usage, de-duplicated across billing, gateway and
 * telemetry) when deps.ai is set. Non-AWS rows in a currency other than the
 * AWS bill's are left out with a warning (no conversion); a provider filter
 * skips the AWS query entirely when it doesn't include "AWS", and so does a
 * filter on an AI dimension (AWS lines have none).
 */
export async function queryCosts(q: CostQuery, deps: CostExplorerDeps): Promise<CostQueryResult> {
  const providerFilter = q.filters.provider;
  const aiFiltered = (Object.keys(q.filters) as CostDimension[]).some((d) => isAiDimension(d) && q.filters[d]?.length);
  const wantsAws = !aiFiltered && (!providerFilter?.length || providerFilter.includes(AWS_PROVIDER)) && awsWhereOf(q.where) !== false;
  const byProvider = <T extends { attrs: { provider: string } }>(ls: T[]) => (providerFilter?.length ? ls.filter((l) => providerFilter.includes(l.attrs.provider)) : ls);
  const warnings: string[] = [];

  const customAll = !deps.demo && deps.custom ? await deps.custom.lines(q.start, q.end) : [];
  const custom = byProvider(customAll);
  // An AWS-only provider filter (total / account / module budgets) never reads the LLM sources.
  const awsOnly = Boolean(providerFilter?.length) && providerFilter!.every((p) => p === AWS_PROVIDER);
  const ai = awsOnly ? undefined : await loadAi(q, deps, warnings);
  const aiLines = byProvider(ai?.lines ?? []);
  if (ai && customAll.length) {
    const aiProviders = new Set(ai.lines.map((l) => l.attrs.provider.toLowerCase()));
    for (const name of new Set(customAll.map((l) => l.attrs.provider))) {
      if (aiProviders.has(name.toLowerCase())) {
        warnings.push(`${AI_WARNING_PREFIX}: the custom provider "${name}" has the same name as an AI vendor connected under LLM. If it imports the same invoice, that spend is counted twice; remove one of them.`);
      }
    }
  }

  let aws: AwsRaw | undefined;
  if (deps.demo) {
    if (wantsAws) aws = { source: "fixture", rows: evaluateFixtureQuery(q, deps.fixtureLines?.(q.start, q.end)), currency: "USD", warnings: [] };
    warnings.unshift("Demo data: fixture CUR rows, not your account.");
  } else if (wantsAws) {
    try {
      aws = await queryAws(awsQueryOf(q), deps);
      warnings.unshift(...aws.warnings);
    } catch (err) {
      // Nothing connected on the AWS side, but imported providers or AI spend can still answer.
      if (!(err instanceof CostQueryError && err.status === 409 && (custom.length || aiLines.length))) throw err;
      warnings.unshift(`${NO_AWS.split(".")[0]}: showing ${custom.length ? "imported custom providers" : ""}${custom.length && aiLines.length ? " and " : ""}${aiLines.length ? "AI spend" : ""} only.`);
    }
  }
  const awsRows = aws ? (aws.source === "fixture" ? aws.rows : relabelAws(q, aws.rows)) : [];
  const aiExtra = (counted: AiCostLine[]): Partial<CostQueryResult> =>
    ai
      ? {
          aiSpend: {
            total: Math.round(counted.reduce((s, l) => s + l.billed, 0) * 1e6) / 1e6,
            providers: [...new Set(counted.map((l) => l.attrs.provider))].sort(),
            bedrockExcluded: r2(ai.bedrockExcluded),
            overlapRemoved: r2(ai.overlapRemoved),
            sources: ai.sources,
          },
        }
      : {};
  const others = [...custom, ...aiLines];
  if (!others.length) {
    if (aws) return shapeResult(aws.source, q, awsRows, aws.currency, warnings, { ...aiExtra([]), ...(aws.bytesScanned !== undefined ? { bytesScanned: aws.bytesScanned } : {}) });
    if (deps.demo) return shapeResult("fixture", q, [], "USD", warnings, aiExtra([]));
    return shapeResult(ai ? "ai" : "custom", q, [], "USD", warnings, { ...(deps.custom ? { customProviders: [] } : {}), ...aiExtra([]) });
  }

  // One currency per result: AWS's when it answered, else the largest other provider's.
  const byCurrency = new Map<string, number>();
  for (const l of others) byCurrency.set(l.currency, (byCurrency.get(l.currency) ?? 0) + Math.abs(l.billed));
  const currency =
    aws && aws.rows.length ? aws.currency : [...byCurrency.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]![0];
  const dropped = new Map<string, { currency: string; billed: number }>();
  for (const l of others) {
    if (l.currency === currency) continue;
    const d = dropped.get(l.attrs.provider) ?? { currency: l.currency, billed: 0 };
    d.billed += l.billed;
    dropped.set(l.attrs.provider, d);
  }
  for (const [name, d] of dropped) {
    warnings.push(`${name} (${d.currency} ${r2(d.billed).toFixed(2)} in range) is not included: its currency differs from ${currency} and Sightline does not convert currencies.`);
  }
  const amortized = q.metric === "amortized" || q.metric === "net_amortized";
  const keptCustom = custom.filter((l) => l.currency === currency);
  const keptAi = aiLines.filter((l) => l.currency === currency);
  const customRows = aggregateAttrLines(q, keptCustom.map((l) => ({ attrs: l.attrs, cost: amortized ? l.effective : l.billed })));
  // AI filters (and every other filter) are applied here; count what survives for the summary.
  const aiCounted = keptAi.filter((l) => lineMatches(q, l.attrs));
  const aiRows = aggregateAttrLines(q, aiCounted.map((l) => ({ attrs: l.attrs, cost: l.billed })), []);
  const rows = [...awsRows, ...customRows, ...aiRows];
  const extra: Partial<CostQueryResult> = {
    ...(deps.custom && !deps.demo ? { customProviders: [...new Set(keptCustom.map((l) => l.attrs.provider))].sort() } : {}),
    ...aiExtra(aiCounted),
    ...(aws?.bytesScanned !== undefined ? { bytesScanned: aws.bytesScanned } : {}),
  };
  const source: CostSource = aws?.source ?? (deps.demo ? "fixture" : keptCustom.length || !keptAi.length ? "custom" : "ai");
  return shapeResult(source, q, rows, currency, warnings, extra);
}

/** The AWS SDK found no credentials at all (nothing connected), as opposed to a failing call. */
export function isNoCredentials(err: unknown): boolean {
  const e = err as { name?: string; message?: string } | undefined;
  return e?.name === "CredentialsProviderError" || /Could not load credentials from any providers/.test(e?.message ?? "");
}
