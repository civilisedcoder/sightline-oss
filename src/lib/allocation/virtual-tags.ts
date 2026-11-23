import { ConfigError } from "@/lib/platform/config-error";
import { normaliseModel } from "@/lib/ai-spend/vendors";
import { compileFilter, FilterSyntaxError } from "@/lib/filter-lang/syntax";
/**
 * Virtual tags: ordered rules that map billing dimensions (account, service,
 * region, usage type, resource ID, existing tags, provider) and AI spend
 * dimensions (model, developer, team, app, usage source) to a virtual tag
 * value, e.g. Team = "payments". AWS lines have no AI dimensions (they read
 * as empty), and their provider is "AWS". Pure and deterministic; no AWS, no AI.
 *
 * Precedence: rules are evaluated top to bottom and the first match wins.
 * Conditions inside a rule are ANDed; values inside a condition are ORed.
 * Rules are applied when a cost query runs, so every change applies to all
 * history ("backfill") unless the tag has backfill switched off, in which
 * case cost before `effectiveFrom` shows as NOT_YET.
 *
 * The same rules compile to (a) a parameterised Athena CASE expression for
 * CUR 2.0 and (b) an in-memory evaluator for Cost Explorer and demo data.
 * Tests check both agree.
 */

export const VTAG_DIMS = ["account", "service", "region", "usage_type", "resource_id", "tag", "provider", "ai_model", "ai_developer", "ai_team", "ai_app", "ai_source"] as const;
export type VtagDim = (typeof VTAG_DIMS)[number];
export const VTAG_OPS = ["in", "not_in", "glob", "not_glob"] as const;
export type VtagOp = (typeof VTAG_OPS)[number];

export interface VtagCondition {
  dim: VtagDim;
  /** Required when dim is "tag": the existing AWS cost-allocation tag key. */
  tagKey?: string;
  op: VtagOp;
  /** in / not_in: exact values. glob / not_glob: patterns with * and ? (case-sensitive). */
  values: string[];
}

export interface VtagRule {
  id: string;
  value: string;
  conditions: VtagCondition[];
  /**
   * The rule written as a filter expression (src/lib/filter-lang), kept as
   * sent. `conditions` is compiled from it, so both always agree.
   */
  filter?: string;
}

export interface VirtualTag {
  id: string;
  key: string;
  description?: string;
  /** Value for cost no rule matches. */
  defaultValue: string;
  /** true: rules apply to all history. false: only from effectiveFrom. */
  backfill: boolean;
  effectiveFrom?: string;
  rules: VtagRule[];
  updatedAt: string;
  updatedBy: string;
}

export const NOT_YET = "(before rules)";
export const UNALLOCATED = "(unallocated)";
export const MAX_RULES = 200;
export const MAX_CONDITIONS = 10;
export const MAX_VALUES = 50;

export class VirtualTagConfigError extends ConfigError {}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const TAG_KEY_RE = /^[\p{L}\p{N} +\-=._:/@]{1,128}$/u;
const VALUE_RE = /^[^\u0000-\u001f]{1,256}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const newId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 10)}`;

/** Glob (* any run, ? one char) → anchored regex source; everything else is literal. */
export function globToRegex(glob: string): string {
  let out = "^";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    const code = glob.charCodeAt(i);
    if (ch === "*") out += ".*";
    else if (ch === "?") out += ".";
    else if (/[A-Za-z0-9_\- ]/.test(ch)) out += ch;
    else if (code < 128) out += `\\${ch}`;
    // Non-ASCII as \uHHHH: identical meaning in JavaScript and Athena (Java) regex.
    else out += `\\u${code.toString(16).padStart(4, "0")}`;
  }
  return `${out}$`;
}

/** Strict validation of a client-supplied virtual tag (never coerces). */
export function parseVirtualTag(raw: unknown, by: string, existing?: VirtualTag, now = new Date()): VirtualTag {
  if (!raw || typeof raw !== "object") throw new VirtualTagConfigError("Body must be an object");
  const r = raw as Record<string, unknown>;
  const key = String(r.key ?? "").trim();
  if (!/^[\p{L}\p{N} _.:/-]{1,64}$/u.test(key)) throw new VirtualTagConfigError("Key must be 1-64 letters, digits, spaces or _ . : / -");
  const defaultValue = String(r.defaultValue ?? UNALLOCATED).trim() || UNALLOCATED;
  if (!VALUE_RE.test(defaultValue)) throw new VirtualTagConfigError("Default value is invalid");
  const backfill = r.backfill !== false;
  let effectiveFrom: string | undefined;
  if (!backfill) {
    effectiveFrom = String(r.effectiveFrom ?? existing?.effectiveFrom ?? now.toISOString().slice(0, 10));
    if (!DATE_RE.test(effectiveFrom) || Number.isNaN(Date.parse(effectiveFrom))) throw new VirtualTagConfigError("effectiveFrom must be YYYY-MM-DD");
  }
  if (!Array.isArray(r.rules)) throw new VirtualTagConfigError("rules must be an array (order = precedence)");
  if (r.rules.length > MAX_RULES) throw new VirtualTagConfigError(`At most ${MAX_RULES} rules`);
  const rules: VtagRule[] = r.rules.map((x, i) => {
    const rr = (x ?? {}) as Record<string, unknown>;
    const value = String(rr.value ?? "").trim();
    if (!VALUE_RE.test(value)) throw new VirtualTagConfigError(`Rule ${i + 1}: value is required`);
    const ruleId = typeof rr.id === "string" && ID_RE.test(rr.id) ? rr.id : newId("r");
    if (typeof rr.filter === "string" && rr.filter.trim()) {
      if (Array.isArray(rr.conditions) && rr.conditions.length) throw new VirtualTagConfigError(`Rule ${i + 1}: use either filter or conditions, not both`);
      return { id: ruleId, value, conditions: ruleFilterConditions(rr.filter, i), filter: rr.filter };
    }
    if (!Array.isArray(rr.conditions) || !rr.conditions.length) throw new VirtualTagConfigError(`Rule ${i + 1}: add at least one condition`);
    if (rr.conditions.length > MAX_CONDITIONS) throw new VirtualTagConfigError(`Rule ${i + 1}: at most ${MAX_CONDITIONS} conditions`);
    const conditions = rr.conditions.map((c, j): VtagCondition => {
      const cc = (c ?? {}) as Record<string, unknown>;
      const where = `Rule ${i + 1}, condition ${j + 1}`;
      if (!(VTAG_DIMS as readonly unknown[]).includes(cc.dim)) throw new VirtualTagConfigError(`${where}: unknown dimension`);
      if (!(VTAG_OPS as readonly unknown[]).includes(cc.op)) throw new VirtualTagConfigError(`${where}: operator must be in, not_in, glob or not_glob`);
      const dim = cc.dim as VtagDim;
      let tagKey: string | undefined;
      if (dim === "tag") {
        tagKey = String(cc.tagKey ?? "").trim();
        if (!TAG_KEY_RE.test(tagKey)) throw new VirtualTagConfigError(`${where}: tag key is required`);
      }
      const values = (Array.isArray(cc.values) ? cc.values : String(cc.values ?? "").split(",")).map((v) => String(v).trim()).filter(Boolean);
      if (!values.length || values.length > MAX_VALUES) throw new VirtualTagConfigError(`${where}: 1-${MAX_VALUES} values`);
      if (!values.every((v) => VALUE_RE.test(v))) throw new VirtualTagConfigError(`${where}: invalid value`);
      if ((cc.op === "glob" || cc.op === "not_glob") && values.some((v) => v.length > 128 || /\*{3,}/.test(v))) throw new VirtualTagConfigError(`${where}: pattern too long or complex`);
      return { dim, ...(tagKey ? { tagKey } : {}), op: cc.op as VtagOp, values: [...new Set(values)] };
    });
    return { id: ruleId, value, conditions };
  });
  const id = existing?.id ?? newId("vt");
  return { id, key, description: typeof r.description === "string" ? r.description.slice(0, 500) : undefined, defaultValue, backfill, effectiveFrom, rules, updatedAt: now.toISOString(), updatedBy: by };
}

/**
 * A rule filter must be one AND group (first match wins across rules, so OR
 * means another rule with the same value) and may not reference virtual tags.
 */
function ruleFilterConditions(filter: string, i: number): VtagCondition[] {
  const where = `Rule ${i + 1}`;
  if (filter.length > 2000) throw new VirtualTagConfigError(`${where}: filter is limited to 2000 characters`);
  let compiled;
  try {
    compiled = compileFilter(filter);
  } catch (err) {
    if (err instanceof FilterSyntaxError) throw new VirtualTagConfigError(`${where}: ${err.message}`);
    throw err;
  }
  if (compiled.vtag) throw new VirtualTagConfigError(`${where}: a rule filter cannot reference another virtual tag`);
  if (compiled.where.length !== 1) throw new VirtualTagConfigError(`${where}: a rule filter must be a single AND group (use IN for alternatives, or add another rule with the same value)`);
  const conds = compiled.where[0]!;
  if (conds.length > MAX_CONDITIONS) throw new VirtualTagConfigError(`${where}: at most ${MAX_CONDITIONS} conditions`);
  return conds;
}

/** Attributes of one cost line (or one Cost Explorer group) the rules see. */
export interface LineAttrs {
  date: string;
  account?: string;
  service?: string;
  region?: string;
  usage_type?: string;
  resource_id?: string;
  /** Existing tags by raw tag key ("team", not "user_team"). */
  tags: Record<string, string>;
  /** Billing provider: absent for AWS lines, the provider name for imported custom-provider and AI spend lines. */
  provider?: string;
  /** AI spend lines only (reconciled LLM usage): normalised model, developer, team, app and usage source. */
  ai_model?: string;
  ai_developer?: string;
  ai_team?: string;
  ai_app?: string;
  ai_source?: string;
}

function attr(a: LineAttrs, c: VtagCondition): string {
  if (c.dim === "tag") return a.tags[c.tagKey!] ?? "";
  if (c.dim === "provider") return a.provider ?? "AWS";
  return a[c.dim] ?? "";
}

const regexCache = new Map<string, RegExp>();
function globMatch(pattern: string, v: string): boolean {
  let re = regexCache.get(pattern);
  if (!re) {
    re = new RegExp(globToRegex(pattern));
    if (regexCache.size > 2000) regexCache.clear();
    regexCache.set(pattern, re);
  }
  return re.test(v);
}

/**
 * AI models are compared on the reconciliation key, so "claude-sonnet-4.5",
 * "anthropic/claude-sonnet-4.5" and "claude-sonnet-4-5" all match the same
 * spend. Values are stored as written (exact round-trip for API/Terraform).
 */
export const matchValues = (dim: string, values: readonly string[]): readonly string[] => (dim === "ai_model" ? values.map((v) => normaliseModel(v) || v) : values);

export function conditionMatches(c: VtagCondition, a: LineAttrs): boolean {
  const v = attr(a, c);
  if (c.op === "in") return matchValues(c.dim, c.values).includes(v);
  if (c.op === "not_in") return !matchValues(c.dim, c.values).includes(v);
  const hit = c.values.some((p) => globMatch(p, v));
  return c.op === "glob" ? hit : !hit;
}

/** Index of the winning rule, -1 for none, -2 for "before effectiveFrom". */
export function matchRule(vt: Pick<VirtualTag, "rules" | "backfill" | "effectiveFrom">, a: LineAttrs): number {
  if (!vt.backfill && vt.effectiveFrom && a.date < vt.effectiveFrom) return -2;
  return vt.rules.findIndex((r) => r.conditions.every((c) => conditionMatches(c, a)));
}

export function evaluateVirtualTag(vt: Pick<VirtualTag, "rules" | "backfill" | "effectiveFrom" | "defaultValue">, a: LineAttrs): string {
  const i = matchRule(vt, a);
  return i === -2 ? NOT_YET : i === -1 ? vt.defaultValue : vt.rules[i]!.value;
}

/** Dimensions a tag's rules read (Cost Explorer can group by at most two). */
export function vtagInputs(vt: Pick<VirtualTag, "rules">): { dims: Set<Exclude<VtagDim, "tag">>; tagKeys: Set<string> } {
  const dims = new Set<Exclude<VtagDim, "tag">>();
  const tagKeys = new Set<string>();
  for (const r of vt.rules) for (const c of r.conditions) {
      if (c.dim === "tag") tagKeys.add(c.tagKey!);
      else dims.add(c.dim);
    }
  return { dims, tagKeys };
}

/** For previews: same rules, but each rule's value is its own id so per-rule cost can be shown. */
export function ruleProbe(vt: VirtualTag): VirtualTag {
  return { ...vt, defaultValue: "rule:none", rules: vt.rules.map((r) => ({ ...r, value: `rule:${r.id}` })) };
}
