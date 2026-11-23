/**
 * Join Bedrock invocation-log usage to billed Bedrock cost rows and split each
 * cost row by token share (pure, deterministic).
 *
 * - A cost row (one day × service × usage type from Cost Explorer) and a log slice
 *   join on day, model, token kind, Region and inference scope. Region and scope
 *   are qualifiers: a row that does not report one matches any value, but slices
 *   that an exactly qualified row can claim are left to that row.
 * - Batch, priority/flex/provisioned, non-token rows and rows whose model cannot
 *   be identified are never split (pass through).
 * - Coverage: when CloudWatch reports more tokens for a model/day/kind than the
 *   logs hold (logging switched on mid-window, a missing bucket), only the logged
 *   share of the row is split; the rest stays on a leftover row. Without a
 *   CloudWatch figure the logs are assumed complete and the pool is reported as
 *   unverified.
 * - Splits are additive: allocations + leftover always equal the cost row.
 */
import { normaliseModelName } from "../../../pricing";
import type { AiSpendRecord } from "../../../types";
import { dedupeKeyFor } from "../../../summarise";
import { marketplaceModelName, shapeFromUsageType, TOKEN_KINDS, type PassThroughReason, type TokenKind, type UsageSlice } from "./parse";

export const INVOCATION_DIM_PREFIX = "invocation:";
export const PRINCIPAL_DIM = `${INVOCATION_DIM_PREFIX}iam-principal`;
export const OTHER_LABEL = "(other values)";

export interface BilledRow {
  day: string;
  service: string;
  usageType: string;
  cost: number;
}

export interface AllocationInput {
  slices: UsageSlice[];
  rows: BilledRow[];
  /** Model display name for a log model id (catalog / price table); undefined = unknown. */
  resolveLogModel: (modelId: string) => string | undefined;
  /** Model display name for a first-party usage type; undefined = unknown. */
  resolveUsageTypeModel: (usageType: string) => string | undefined;
  /** CloudWatch tokens per `${day}|${accountId}|${region}|${bareModelId}|${kind}`. */
  cloudWatchTokens?: Map<string, number>;
  /** requestMetadata keys to expose as dimensions (principal is always added). */
  metadataKeys: string[];
  currency: string;
  payerAccountId: string;
  /** Max labels per dimension before the rest are grouped as "(other values)". */
  maxLabels?: number;
}

export interface InvocationLogStats {
  rowsTotal: number;
  rowsEligible: number;
  rowsMatched: number;
  costTotal: number;
  costEligible: number;
  /** Cost split onto logged usage. */
  costEnriched: number;
  /** Matched rows' share not covered by logs (CloudWatch saw more tokens). */
  costLeftover: number;
  /** Rows never split. */
  costPassThrough: number;
  passThrough: Record<PassThroughReason | "no-matching-logs", { rows: number; cost: number }>;
  tokensLogged: number;
  /** Logged tokens that joined a cost row. */
  tokensKept: number;
  pools: { verified: number; unverified: number };
  /** Logged model ids that could not be resolved to a billed model (top 10 by tokens). */
  unknownLogModels: { modelId: string; tokens: number }[];
  dimensions: string[];
}

export interface AllocationResult {
  records: AiSpendRecord[];
  stats: InvocationLogStats;
}

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

interface Row extends BilledRow {
  model?: string;
  modelKey?: string;
  kind?: TokenKind;
  scope?: "global";
  region?: string;
  pass?: PassThroughReason;
}

interface Slice extends UsageSlice {
  model?: string;
  modelKey?: string;
}

function poolKey(day: string, modelKey: string, kind: TokenKind) {
  return `${day}|${modelKey}|${kind}`;
}

/** Choose metadata keys: configured ones, else the 5 keys carrying the most tokens. */
export function chooseMetadataKeys(slices: UsageSlice[], configured: string[], max = 5): string[] {
  if (configured.length) return configured.slice(0, max);
  const weight = new Map<string, number>();
  for (const s of slices) {
    const t = TOKEN_KINDS.reduce((a, k) => a + s.tokens[k], 0);
    for (const k of Object.keys(s.metadata)) weight.set(k, (weight.get(k) ?? 0) + t);
  }
  return [...weight.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([k]) => k);
}

export function allocateInvocationCosts(input: AllocationInput): AllocationResult {
  const maxLabels = input.maxLabels ?? 25;
  const dims = [...input.metadataKeys.map((k) => `${INVOCATION_DIM_PREFIX}${k}`), PRINCIPAL_DIM];
  const passThrough: InvocationLogStats["passThrough"] = {
    "not-token-usage": { rows: 0, cost: 0 },
    batch: { rows: 0, cost: 0 },
    "non-standard-tier": { rows: 0, cost: 0 },
    "unknown-model": { rows: 0, cost: 0 },
    "no-matching-logs": { rows: 0, cost: 0 },
  };

  // Resolve log slices.
  const unknown = new Map<string, number>();
  const slices: Slice[] = input.slices.map((s) => {
    const model = input.resolveLogModel(s.modelId);
    const modelKey = model ? normaliseModelName(model) : undefined;
    if (!modelKey) unknown.set(s.modelId, (unknown.get(s.modelId) ?? 0) + TOKEN_KINDS.reduce((a, k) => a + s.tokens[k], 0));
    return { ...s, model, modelKey: modelKey || undefined };
  });
  const byPool = new Map<string, Slice[]>();
  for (const s of slices) {
    if (!s.modelKey) continue;
    for (const k of TOKEN_KINDS) {
      if (s.tokens[k] <= 0) continue;
      const pk = poolKey(s.day, s.modelKey, k);
      const list = byPool.get(pk) ?? [];
      list.push(s);
      byPool.set(pk, list);
    }
  }

  // Shape cost rows.
  const rows: Row[] = input.rows
    .filter((r) => Number.isFinite(r.cost) && r.cost !== 0)
    .map((r) => {
      const shape = shapeFromUsageType(r.usageType);
      const model = marketplaceModelName(r.service) ?? input.resolveUsageTypeModel(r.usageType);
      const modelKey = model ? normaliseModelName(model) : "";
      const pass = shape.pass ?? (modelKey ? undefined : "unknown-model");
      return { ...r, ...shape, model, modelKey: modelKey || undefined, pass };
    });
  // Exactly-qualified rows (Region known) per pool, to keep wildcard rows off their slices.
  const exact = new Set<string>();
  for (const r of rows) {
    if (r.pass || !r.kind || !r.modelKey || !r.region) continue;
    exact.add(`${poolKey(r.day, r.modelKey, r.kind)}|${r.region}|${r.scope ?? "*"}`);
  }
  const hasExact = (pk: string, s: Slice) => exact.has(`${pk}|${s.region}|*`);

  // Allocation accumulators: one record per (day, dim, label, model, region, account).
  const acc = new Map<string, { day: string; dim: string; label: string; model: string; region: string; accountId: string; cost: number; input: number; output: number; invocations: number }>();
  const add = (day: string, dim: string, label: string, model: string, region: string, accountId: string, cost: number, kind?: TokenKind, tokens = 0) => {
    const k = [day, dim, label, model, region, accountId].join("\u0000");
    const a = acc.get(k) ?? { day, dim, label, model, region, accountId, cost: 0, input: 0, output: 0, invocations: 0 };
    a.cost += cost;
    if (kind === "output") a.output += tokens;
    else if (kind) a.input += tokens;
    acc.set(k, a);
  };

  const kept = new Map<Slice, Set<TokenKind>>();
  let costTotal = 0;
  let costEligible = 0;
  let costEnriched = 0;
  let costLeftover = 0;
  let rowsEligible = 0;
  let rowsMatched = 0;
  let verified = 0;
  let unverified = 0;

  for (const r of rows) {
    costTotal += r.cost;
    if (r.pass || !r.kind || !r.modelKey) {
      const reason = r.pass ?? "not-token-usage";
      passThrough[reason].rows += 1;
      passThrough[reason].cost += r.cost;
      continue;
    }
    rowsEligible += 1;
    costEligible += r.cost;
    const pk = poolKey(r.day, r.modelKey, r.kind);
    const kind = r.kind;
    const candidates = (byPool.get(pk) ?? []).filter((s) => {
      if (r.region && s.region !== r.region) return false;
      if (r.scope === "global") return s.scope === "global";
      // Wildcard qualifiers: leave slices an exactly qualified row claims.
      if (!r.region && hasExact(pk, s)) return false;
      if (s.scope === "global" && exact.has(`${pk}|${s.region}|global`)) return false;
      return true;
    });
    const logged = candidates.reduce((a, s) => a + s.tokens[kind], 0);
    if (logged <= 0) {
      passThrough["no-matching-logs"].rows += 1;
      passThrough["no-matching-logs"].cost += r.cost;
      continue;
    }
    rowsMatched += 1;
    // Coverage per CloudWatch series (account × region × model id).
    const groups = new Map<string, number>();
    for (const s of candidates) {
      const g = `${s.day}|${s.accountId}|${s.region}|${s.bareModelId}|${kind}`;
      groups.set(g, (groups.get(g) ?? 0) + s.tokens[kind]);
    }
    let trueTotal = 0;
    let anyVerified = false;
    for (const [g, t] of groups) {
      const cw = input.cloudWatchTokens?.get(g);
      if (cw !== undefined && cw > 0) anyVerified = true;
      trueTotal += Math.max(t, cw ?? 0);
    }
    if (anyVerified) verified += 1;
    else unverified += 1;
    const covered = trueTotal > 0 ? logged / trueTotal : 1;
    const splittable = r.cost * covered;
    let allocated = 0;
    const model = r.model ?? "unidentified";
    for (const s of candidates) {
      const share = r6(splittable * (s.tokens[kind] / logged));
      allocated += share;
      const ks = kept.get(s) ?? new Set<TokenKind>();
      ks.add(kind);
      kept.set(s, ks);
      for (const d of dims) {
        const label = d === PRINCIPAL_DIM ? s.principal : s.metadata[d.slice(INVOCATION_DIM_PREFIX.length)];
        add(r.day, d, label ?? "unattributed", model, s.region, s.accountId, share, kind, s.tokens[kind]);
      }
    }
    const leftover = r6(r.cost - allocated);
    costEnriched += allocated;
    costLeftover += leftover;
    if (Math.abs(leftover) > 0) {
      for (const d of dims) add(r.day, d, "unattributed", model, r.region ?? "global", input.payerAccountId, leftover);
    }
  }

  // Cap label cardinality per dimension (by cost); the tail becomes "(other values)".
  const perDim = new Map<string, Map<string, number>>();
  for (const a of acc.values()) {
    const m = perDim.get(a.dim) ?? new Map<string, number>();
    m.set(a.label, (m.get(a.label) ?? 0) + a.cost);
    perDim.set(a.dim, m);
  }
  const keep = new Map<string, Set<string>>();
  for (const [d, m] of perDim) {
    const top = [...m.entries()].filter(([l]) => l !== "unattributed").sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    keep.set(d, new Set(top.slice(0, maxLabels).map(([l]) => l)));
  }
  const merged = new Map<string, { day: string; dim: string; label: string; model: string; region: string; accountId: string; cost: number; input: number; output: number }>();
  for (const a of acc.values()) {
    const label = a.label === "unattributed" || keep.get(a.dim)?.has(a.label) ? a.label : OTHER_LABEL;
    const k = [a.day, a.dim, label, a.model, a.region, a.accountId].join("\u0000");
    const m = merged.get(k) ?? { ...a, label, cost: 0, input: 0, output: 0 };
    m.cost += a.cost;
    m.input += a.input;
    m.output += a.output;
    merged.set(k, m);
  }

  const records: AiSpendRecord[] = [...merged.values()]
    .sort((a, b) => a.day.localeCompare(b.day) || a.dim.localeCompare(b.dim) || a.label.localeCompare(b.label) || a.model.localeCompare(b.model) || a.region.localeCompare(b.region) || a.accountId.localeCompare(b.accountId))
    .map((a) => {
      const base: Omit<AiSpendRecord, "dedupeKey"> = {
        source: "bedrock-invocation-logs",
        view: "attribution",
        provider: "aws-bedrock",
        model: a.model,
        region: a.region,
        accountId: a.accountId,
        period: a.day,
        cost: r6(a.cost),
        currency: input.currency,
        ...(a.input ? { inputTokens: a.input } : {}),
        ...(a.output ? { outputTokens: a.output } : {}),
        attributionDimension: a.dim,
        attribution: a.label === "unattributed" ? "unattributed" : { [a.dim]: a.label },
      };
      return { ...base, dedupeKey: dedupeKeyFor(base) };
    });

  let tokensLogged = 0;
  let tokensKept = 0;
  for (const s of slices) {
    for (const k of TOKEN_KINDS) {
      tokensLogged += s.tokens[k];
      if (kept.get(s)?.has(k)) tokensKept += s.tokens[k];
    }
  }
  const costPassThrough = Object.values(passThrough).reduce((a, p) => a + p.cost, 0);
  for (const p of Object.values(passThrough)) p.cost = r6(p.cost);
  return {
    records,
    stats: {
      rowsTotal: rows.length,
      rowsEligible,
      rowsMatched,
      costTotal: r6(costTotal),
      costEligible: r6(costEligible),
      costEnriched: r6(costEnriched),
      costLeftover: r6(costLeftover),
      costPassThrough: r6(costPassThrough),
      passThrough,
      tokensLogged,
      tokensKept,
      pools: { verified, unverified },
      unknownLogModels: [...unknown.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([modelId, tokens]) => ({ modelId, tokens })),
      dimensions: dims,
    },
  };
}
