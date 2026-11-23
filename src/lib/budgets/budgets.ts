/**
 * Sightline-native budgets: monthly amount over a scope (total, module,
 * service, account or tag), evaluated deterministically against month-to-date
 * actuals with a run-rate forecast. AWS Budgets are read alongside, read-only.
 */
import { AI_DIMENSIONS, AWS_PROVIDER, type AiDimension, type CostDimension, type CostQuery } from "@/lib/cost-data/types";
import { PROVIDER_LABELS } from "@/lib/ai-spend/vendors";
import { TAG_KEY_RE } from "@/lib/cost-data/validate";
import { ConfigError } from "@/lib/platform/config-error";
import { compileFilter, FilterSyntaxError, filtersToExpression, toQueryParts } from "@/lib/filter-lang";

export type BudgetScopeKind = "total" | "module" | "service" | "account" | "region" | "tag" | "vtag" | "provider" | "ai" | AiDimension | "filter";
export const BUDGET_SCOPE_KINDS: readonly BudgetScopeKind[] = ["total", "module", "service", "account", "region", "tag", "vtag", "provider", "ai", ...AI_DIMENSIONS, "filter"];

export interface BudgetScope {
  kind: BudgetScopeKind;
  /**
   * module: "aws" | "llm"; provider: "AWS", custom provider and/or AI vendor names; service/account/region/tag:
   * matching values. ai: all AI spend (no values). ai_model / ai_developer / ai_team / ai_app / ai_source:
   * AI spend with those attribute values.
   */
  values: string[];
  tagKey?: string;
  /** vtag scope: the virtual tag whose values are listed in `values`. */
  vtagId?: string;
  /**
   * filter scope: a filter expression (src/lib/filter-lang), stored verbatim.
   * Matches across providers unless it says costs.provider = 'aws'.
   */
  expression?: string;
}

export interface SightlineBudget {
  id: string;
  name: string;
  /** Monthly limit in the cost data currency. */
  amount: number;
  scope: BudgetScope;
  /** Warn when actual or forecast passes this % of the amount. */
  alertPercent: number;
  createdAt: string;
}

export type BudgetStatus = "ok" | "warn" | "forecast-over" | "over";

export interface BudgetEvaluation {
  budgetId: string;
  month: string;
  actual: number;
  forecast: number;
  amount: number;
  percentUsed: number;
  forecastPercent: number;
  daysElapsed: number;
  daysInMonth: number;
  dailyRunRate: number;
  status: BudgetStatus;
  currency: string;
  basis: string;
  daily: { date: string; cost: number }[];
}

export class BudgetError extends ConfigError {}

/** AWS services counted as the LLM module (plus all AI spend from LLM usage sources). */
export const LLM_MODULE_SERVICES = ["AmazonBedrock"];

const NAME_RE = /^[\p{L}\p{N} _.,:()/&+-]{1,80}$/u;
const VALUE_RE = /^[^\u0000-\u001f]{1,256}$/;

export function validateBudget(raw: unknown, now = new Date()): Omit<SightlineBudget, "id"> {
  if (!raw || typeof raw !== "object") throw new BudgetError("Budget must be an object");
  const r = raw as Record<string, unknown>;
  const name = typeof r.name === "string" ? r.name.trim() : "";
  if (!NAME_RE.test(name)) throw new BudgetError("Name is required (max 80 characters)");
  const amount = Number(r.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) throw new BudgetError("Amount must be a positive monthly figure");
  const alertPercent = r.alertPercent === undefined ? 80 : Number(r.alertPercent);
  if (!Number.isFinite(alertPercent) || alertPercent < 1 || alertPercent > 200) throw new BudgetError("Alert % must be 1-200");
  const s = (r.scope ?? { kind: "total", values: [] }) as Record<string, unknown>;
  const kind = s.kind as BudgetScopeKind;
  if (!BUDGET_SCOPE_KINDS.includes(kind)) throw new BudgetError("Unknown scope");
  const rawValues = Array.isArray(s.values) ? s.values.map((v) => String(v).trim()).filter(Boolean) : [];
  if (rawValues.length > 50 || rawValues.some((v) => !VALUE_RE.test(v))) throw new BudgetError("Scope values are invalid");
  const values = rawValues;
  const valueless = kind === "total" || kind === "ai" || kind === "filter";
  let expression: string | undefined;
  if (kind === "filter") {
    expression = typeof s.expression === "string" ? s.expression : "";
    if (!expression.trim()) throw new BudgetError("Filter budgets need a filter expression");
    if (expression.length > 4000) throw new BudgetError("Filter expression is limited to 4000 characters");
    try {
      compileFilter(expression);
    } catch (err) {
      if (err instanceof FilterSyntaxError) throw new BudgetError(err.message);
      throw err;
    }
  }
  if (!valueless && !values.length) throw new BudgetError("Pick at least one value for this scope");
  if (kind === "module" && values.some((v) => v !== "aws" && v !== "llm")) throw new BudgetError("Module must be aws or llm");
  if (kind === "account" && values.some((v) => !/^\d{12}$/.test(v))) throw new BudgetError("Accounts must be 12-digit IDs");
  const tagKey = typeof s.tagKey === "string" ? s.tagKey.trim() : undefined;
  if (kind === "tag" && (!tagKey || !TAG_KEY_RE.test(tagKey))) throw new BudgetError("Tag budgets need a valid tag key");
  const vtagId = typeof s.vtagId === "string" ? s.vtagId.trim() : undefined;
  if (kind === "vtag" && (!vtagId || !/^[A-Za-z0-9_-]{1,64}$/.test(vtagId))) throw new BudgetError("Virtual tag budgets need a virtual tag");
  return {
    name,
    amount: Math.round(amount * 100) / 100,
    alertPercent,
    scope: { kind, values: valueless ? [] : [...new Set(values)], ...(kind === "tag" ? { tagKey } : {}), ...(kind === "vtag" ? { vtagId } : {}), ...(kind === "filter" ? { expression } : {}) },
    createdAt: now.toISOString(),
  };
}

export function monthWindow(now: Date): { start: string; end: string; monthEnd: string; daysInMonth: number; daysElapsed: number } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const start = new Date(Date.UTC(y, m, 1));
  const monthEnd = new Date(Date.UTC(y, m + 1, 1));
  const tomorrow = new Date(Date.UTC(y, m, now.getUTCDate() + 1));
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { start: iso(start), end: iso(tomorrow), monthEnd: iso(monthEnd), daysInMonth: Math.round((monthEnd.getTime() - start.getTime()) / 86_400_000), daysElapsed: now.getUTCDate() };
}

/** Every AI spend line has one of these usage-source labels, so this filter selects exactly the AI spend. */
export const ALL_AI_SPEND: Partial<Record<CostDimension, string[]>> = { ai_source: Object.values(PROVIDER_LABELS) };

/**
 * The cost queries that measure a budget: include (+ also) − subtract.
 * Module "aws" = the AWS bill except the LLM services; since filters are
 * inclusive only, it is measured as the AWS bill minus the LLM query. Module
 * "llm" = Bedrock on the AWS bill plus all AI spend from LLM usage sources
 * (reconciled, Bedrock never counted twice; see llm-usage/cost-source.ts).
 */
export function budgetQueries(b: Pick<SightlineBudget, "scope">, now: Date): { include: CostQuery; also?: CostQuery; subtract?: CostQuery } {
  const w = monthWindow(now);
  const all: CostQuery = { start: w.start, end: w.end, groupBy: "service", filters: {}, metric: "unblended", limit: 50 };
  // Total, module and account budgets measure the AWS bill only, so importing a
  // custom provider never changes them. Provider budgets pick providers explicitly;
  // service, region, tag and virtual tag budgets match across providers. AI budgets
  // match AI spend only (AWS and custom lines have no AI attributes).
  const base: CostQuery = { ...all, filters: { provider: [AWS_PROVIDER] } };
  const s = b.scope;
  const dimOf: Record<string, CostDimension> = { service: "service", account: "account", region: "region", tag: "tag", vtag: "vtag", provider: "provider" };
  for (const d of AI_DIMENSIONS) dimOf[d] = d;
  const aiAll: CostQuery = { ...all, filters: ALL_AI_SPEND };
  if (s.kind === "total") return { include: base };
  if (s.kind === "filter") {
    const parts = toQueryParts(compileFilter(s.expression ?? ""));
    return { include: { ...all, filters: parts.filters, ...(parts.tagKey ? { tagKey: parts.tagKey } : {}), ...(parts.vtagId ? { vtagId: parts.vtagId } : {}), ...(parts.where ? { where: parts.where } : {}) } };
  }
  if (s.kind === "ai") return { include: aiAll };
  if (s.kind === "account") return { include: { ...base, filters: { provider: [AWS_PROVIDER], account: s.values } } };
  if (s.kind === "module") {
    const bedrock: CostQuery = { ...base, filters: { provider: [AWS_PROVIDER], service: LLM_MODULE_SERVICES } };
    if (s.values.includes("aws") && s.values.includes("llm")) return { include: base, also: aiAll };
    return s.values.includes("llm") ? { include: bedrock, also: aiAll } : { include: base, subtract: bedrock };
  }
  return { include: { ...all, filters: { [dimOf[s.kind]!]: s.values }, ...(s.kind === "tag" ? { tagKey: s.tagKey } : {}), ...(s.kind === "vtag" ? { vtagId: s.vtagId } : {}) } };
}

/**
 * A budget's scope as text: the filter expression it measures (module and AI
 * budgets, which combine several queries, are described in words).
 */
export function budgetScopeText(scope: BudgetScope, now = new Date()): string {
  if (scope.kind === "filter") return scope.expression ?? "";
  if (scope.kind === "module") return scope.values.map((v) => (v === "llm" ? "LLM module (Bedrock + AI vendor spend)" : "AWS module (AWS bill except Bedrock)")).join(" + ");
  if (scope.kind === "ai") return "All AI spend (LLM usage sources)";
  const q = budgetQueries({ scope }, now).include;
  return filtersToExpression(q.filters, { tagKey: q.tagKey, vtagId: q.vtagId });
}

export function evaluateBudget(
  b: SightlineBudget,
  daily: { date: string; cost: number }[],
  currency: string,
  now: Date
): BudgetEvaluation {
  const w = monthWindow(now);
  const days = daily.filter((d) => d.date >= w.start && d.date < w.end).sort((a, c) => a.date.localeCompare(c.date));
  const actual = days.reduce((s, d) => s + d.cost, 0);
  // Run rate: mean of the last 7 complete days (today is partial), or of what exists.
  const today = now.toISOString().slice(0, 10);
  const complete = days.filter((d) => d.date < today);
  const recent = complete.slice(-7);
  const rate = recent.length ? recent.reduce((s, d) => s + d.cost, 0) / recent.length : w.daysElapsed ? actual / w.daysElapsed : 0;
  const remaining = w.daysInMonth - w.daysElapsed;
  // Today is partial: forecast the rest of today too when we use a complete-day rate.
  const todayCost = days.find((d) => d.date === today)?.cost ?? 0;
  const todayTopUp = recent.length ? Math.max(0, rate - todayCost) : 0;
  const forecast = actual + todayTopUp + rate * Math.max(0, remaining);
  const pct = b.amount ? actual / b.amount : 0;
  const fpct = b.amount ? forecast / b.amount : 0;
  const status: BudgetStatus = pct >= 1 ? "over" : fpct >= 1 ? "forecast-over" : Math.max(pct, fpct) * 100 >= b.alertPercent ? "warn" : "ok";
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    budgetId: b.id,
    month: w.start.slice(0, 7),
    actual: r2(actual),
    forecast: r2(forecast),
    amount: b.amount,
    percentUsed: Math.round(pct * 1000) / 10,
    forecastPercent: Math.round(fpct * 1000) / 10,
    daysElapsed: w.daysElapsed,
    daysInMonth: w.daysInMonth,
    dailyRunRate: r2(rate),
    status,
    currency,
    basis: `Forecast = month-to-date ${r2(actual)} + ${recent.length || w.daysElapsed}-day average ${r2(rate)}/day × ${remaining} remaining days${todayTopUp ? ` (+${r2(todayTopUp)} to complete today)` : ""}.`,
    daily: days.map((d) => ({ date: d.date, cost: r2(d.cost) })),
  };
}

/** Sum rows per date (optionally minus a second series). */
export function dailyTotals(rows: { date: string; cost: number }[], minus: { date: string; cost: number }[] = []): { date: string; cost: number }[] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.date, (m.get(r.date) ?? 0) + r.cost);
  for (const r of minus) m.set(r.date, (m.get(r.date) ?? 0) - r.cost);
  return [...m.entries()].map(([date, cost]) => ({ date, cost: Math.max(0, cost) })).sort((a, b) => a.date.localeCompare(b.date));
}
