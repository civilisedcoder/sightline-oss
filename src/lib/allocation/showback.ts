/**
 * Cost allocation and showback. A policy picks a virtual tag whose values
 * are teams / cost centres, and shared-cost pools (other values of the same
 * tag, e.g. "Shared platform" or "(unallocated)") that are split across
 * teams evenly, in proportion to their direct cost, or by fixed percentages.
 *
 * Pure and deterministic. Money is split in integer cents with the
 * largest-remainder method, so team totals always add up to the pool and the
 * report reconciles exactly to the billed total.
 */
import { newId, VirtualTagConfigError, type VirtualTag } from "./virtual-tags";

export type SplitMethod = "even" | "proportional" | "fixed";

export interface Team {
  /** A value of the policy's virtual tag. */
  value: string;
  costCentre?: string;
  owner?: string;
}

export interface SharedPool {
  id: string;
  name: string;
  /** Virtual tag values whose cost forms this pool. */
  values: string[];
  method: SplitMethod;
  /** Teams sharing the pool (default: all teams). */
  targets?: string[];
  /** method "fixed": team value → percent, summing to 100. */
  percentages?: Record<string, number>;
}

export interface AllocationPolicy {
  id: string;
  name: string;
  vtagId: string;
  teams: Team[];
  sharedPools: SharedPool[];
  updatedAt: string;
  updatedBy: string;
}

const str = (v: unknown, max = 256) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

export function parseAllocationPolicy(raw: unknown, by: string, vtags: VirtualTag[], existing?: AllocationPolicy, now = new Date()): AllocationPolicy {
  if (!raw || typeof raw !== "object") throw new VirtualTagConfigError("Body must be an object");
  const r = raw as Record<string, unknown>;
  const name = str(r.name, 100);
  if (!name) throw new VirtualTagConfigError("Name is required");
  const vtagId = str(r.vtagId, 64);
  if (!vtags.some((v) => v.id === vtagId)) throw new VirtualTagConfigError("Pick the virtual tag whose values are your teams / cost centres");
  if (!Array.isArray(r.teams) || !r.teams.length || r.teams.length > 500) throw new VirtualTagConfigError("Add 1-500 teams");
  const teams: Team[] = r.teams.map((t, i) => {
    const tt = (t ?? {}) as Record<string, unknown>;
    const value = str(tt.value);
    if (!value) throw new VirtualTagConfigError(`Team ${i + 1}: value is required`);
    return { value, ...(str(tt.costCentre, 64) ? { costCentre: str(tt.costCentre, 64) } : {}), ...(str(tt.owner, 128) ? { owner: str(tt.owner, 128) } : {}) };
  });
  const teamSet = new Set(teams.map((t) => t.value));
  if (teamSet.size !== teams.length) throw new VirtualTagConfigError("Team values must be unique");
  const pools = Array.isArray(r.sharedPools) ? r.sharedPools : [];
  if (pools.length > 20) throw new VirtualTagConfigError("At most 20 shared pools");
  const seen = new Set<string>();
  const sharedPools: SharedPool[] = pools.map((p, i) => {
    const pp = (p ?? {}) as Record<string, unknown>;
    const where = `Shared pool ${i + 1}`;
    const pname = str(pp.name, 100) || `Shared ${i + 1}`;
    const values = (Array.isArray(pp.values) ? pp.values : String(pp.values ?? "").split(",")).map((v) => str(v)).filter(Boolean);
    if (!values.length) throw new VirtualTagConfigError(`${where}: add the virtual tag values that make up the pool`);
    for (const v of values) {
      if (teamSet.has(v)) throw new VirtualTagConfigError(`${where}: "${v}" is a team; a value can't be both a team and shared`);
      if (seen.has(v)) throw new VirtualTagConfigError(`${where}: "${v}" is already in another pool`);
      seen.add(v);
    }
    const method = pp.method as SplitMethod;
    if (!["even", "proportional", "fixed"].includes(method)) throw new VirtualTagConfigError(`${where}: method must be even, proportional or fixed`);
    let targets: string[] | undefined;
    if (Array.isArray(pp.targets) && pp.targets.length) {
      targets = [...new Set(pp.targets.map((v) => str(v)).filter(Boolean))];
      const bad = targets.find((t) => !teamSet.has(t));
      if (bad) throw new VirtualTagConfigError(`${where}: "${bad}" is not a team`);
    }
    let percentages: Record<string, number> | undefined;
    if (method === "fixed") {
      const raw = (pp.percentages ?? {}) as Record<string, unknown>;
      percentages = {};
      for (const [k, v] of Object.entries(raw)) {
        const n = Number(v);
        if (!teamSet.has(k)) throw new VirtualTagConfigError(`${where}: "${k}" is not a team`);
        if (!Number.isFinite(n) || n < 0 || n > 100) throw new VirtualTagConfigError(`${where}: percentages must be 0-100`);
        if (n > 0) percentages[k] = n;
      }
      const sum = Object.values(percentages).reduce((s, n) => s + n, 0);
      if (Math.abs(sum - 100) > 0.001) throw new VirtualTagConfigError(`${where}: fixed percentages must add up to 100 (now ${Math.round(sum * 1000) / 1000})`);
      targets = Object.keys(percentages);
    }
    const id = typeof pp.id === "string" && ID_RE.test(pp.id) ? pp.id : newId("pool");
    return { id, name: pname, values, method, ...(targets ? { targets } : {}), ...(percentages ? { percentages } : {}) };
  });
  return { id: existing?.id ?? newId("al"), name, vtagId, teams, sharedPools, updatedAt: now.toISOString(), updatedBy: by };
}

/** Split integer cents by weights with the largest-remainder method (sum is exact). */
export function splitCents(total: number, weights: number[]): number[] {
  const n = weights.length;
  if (!n) return [];
  const w = weights.map((x) => (Number.isFinite(x) && x > 0 ? x : 0));
  const sum = w.reduce((s, x) => s + x, 0);
  const eff = sum > 0 ? w : w.map(() => 1);
  const effSum = sum > 0 ? sum : n;
  const sign = total < 0 ? -1 : 1;
  const abs = Math.abs(total);
  const exact = eff.map((x) => (abs * x) / effSum);
  const base = exact.map(Math.floor);
  let rest = abs - base.reduce((s, x) => s + x, 0);
  const order = exact.map((x, i) => ({ i, frac: x - base[i]! })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; rest > 0; k = (k + 1) % n, rest--) base[order[k]!.i]! += 1;
  return base.map((x) => x * sign);
}

export interface ShowbackLine {
  team: string;
  costCentre?: string;
  owner?: string;
  direct: number;
  shared: Record<string, number>;
  sharedTotal: number;
  total: number;
}

export interface ShowbackResult {
  policyId: string;
  start: string;
  end: string;
  currency: string;
  lines: ShowbackLine[];
  pools: { id: string; name: string; method: SplitMethod; cost: number }[];
  /** Values that are neither a team nor in a pool (shown, never hidden). */
  unassigned: { value: string; cost: number }[];
  total: number;
  /** Sum of lines + unassigned; equals total (to the cent). */
  reconciled: boolean;
}

const cents = (n: number) => Math.round(n * 100);

/** Allocate period totals by virtual tag value. */
export function computeShowback(policy: AllocationPolicy, byValue: Map<string, number>, ctx: { start: string; end: string; currency: string }): ShowbackResult {
  const teamValues = policy.teams.map((t) => t.value);
  const direct = new Map(teamValues.map((t) => [t, cents(byValue.get(t) ?? 0)]));
  const shared = new Map(teamValues.map((t) => [t, {} as Record<string, number>]));
  const poolValues = new Set(policy.sharedPools.flatMap((p) => p.values));
  const pools: ShowbackResult["pools"] = [];
  for (const p of policy.sharedPools) {
    const poolCents = p.values.reduce((s, v) => s + cents(byValue.get(v) ?? 0), 0);
    pools.push({ id: p.id, name: p.name, method: p.method, cost: poolCents / 100 });
    const targets = p.targets?.length ? p.targets : teamValues;
    const weights = p.method === "even" ? targets.map(() => 1) : p.method === "proportional" ? targets.map((t) => Math.max(0, direct.get(t) ?? 0)) : targets.map((t) => p.percentages?.[t] ?? 0);
    splitCents(poolCents, weights).forEach((c, i) => {
      const s = shared.get(targets[i]!)!;
      s[p.name] = (s[p.name] ?? 0) + c;
    });
  }
  const lines: ShowbackLine[] = policy.teams.map((t) => {
    const s = shared.get(t.value)!;
    const sharedTotal = Object.values(s).reduce((a, b) => a + b, 0);
    const d = direct.get(t.value)!;
    return {
      team: t.value,
      ...(t.costCentre ? { costCentre: t.costCentre } : {}),
      ...(t.owner ? { owner: t.owner } : {}),
      direct: d / 100,
      shared: Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v / 100])),
      sharedTotal: sharedTotal / 100,
      total: (d + sharedTotal) / 100,
    };
  });
  const teamSet = new Set(teamValues);
  const unassigned = [...byValue.entries()]
    .filter(([v]) => !teamSet.has(v) && !poolValues.has(v))
    .map(([value, cost]) => ({ value, cost: cents(cost) / 100 }))
    .filter((u) => u.cost !== 0)
    .sort((a, b) => b.cost - a.cost);
  const totalCents = [...byValue.values()].reduce((s, v) => s + cents(v), 0);
  const allocated = lines.reduce((s, l) => s + Math.round(l.total * 100), 0) + unassigned.reduce((s, u) => s + Math.round(u.cost * 100), 0);
  return { policyId: policy.id, ...ctx, lines, pools, unassigned, total: totalCents / 100, reconciled: allocated === totalCents };
}

function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function showbackToCsv(r: ShowbackResult): string {
  const poolNames = r.pools.map((p) => p.name);
  const head = ["team", "cost_centre", "owner", "direct", ...poolNames.map((n) => `shared:${n}`), "total", "currency", "start", "end"];
  const out = [head.map(csvCell).join(",")];
  for (const l of r.lines) {
    out.push([l.team, l.costCentre ?? "", l.owner ?? "", l.direct.toFixed(2), ...poolNames.map((n) => (l.shared[n] ?? 0).toFixed(2)), l.total.toFixed(2), r.currency, r.start, r.end].map(csvCell).join(","));
  }
  for (const u of r.unassigned) out.push([`(unassigned) ${u.value}`, "", "", u.cost.toFixed(2), ...poolNames.map(() => "0.00"), u.cost.toFixed(2), r.currency, r.start, r.end].map(csvCell).join(","));
  return out.join("\n") + "\n";
}
