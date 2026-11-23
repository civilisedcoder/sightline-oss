/** Budget storage (in the AWS module's setup record) and evaluation. */
import { resolveQueryVtag } from "@/lib/allocation/store";
import { randomUUID } from "crypto";
import { queryCosts, type CostExplorerDeps } from "@/lib/cost-data/explorer";
import { fixtureIncidentLines } from "@/lib/cost-data/fixtures";
import { initialAwsSetup, type AwsSetupState } from "@/lib/setup/state";
import type { ScanStore } from "@/lib/store/types";
import { budgetQueries, dailyTotals, evaluateBudget, validateBudget, BudgetError, type BudgetEvaluation, type SightlineBudget } from "./budgets";

export const MAX_BUDGETS = 100;

async function loadAws(store: ScanStore): Promise<AwsSetupState> {
  return ((await store.getSetupState("aws")) as AwsSetupState | undefined) ?? initialAwsSetup();
}

export async function listBudgets(store: ScanStore): Promise<SightlineBudget[]> {
  return (await loadAws(store)).budgets ?? [];
}

export async function createBudget(store: ScanStore, raw: unknown, now = new Date()): Promise<SightlineBudget> {
  const s = await loadAws(store);
  const list = s.budgets ?? [];
  if (list.length >= MAX_BUDGETS) throw new BudgetError(`At most ${MAX_BUDGETS} budgets`);
  const b: SightlineBudget = { id: randomUUID(), ...validateBudget(raw, now) };
  await store.saveSetupState("aws", { ...s, budgets: [...list, b], updatedAt: now.toISOString() });
  return b;
}


export async function getBudget(store: ScanStore, id: string): Promise<SightlineBudget | undefined> {
  return (await listBudgets(store)).find((b) => b.id === id);
}

export async function updateBudget(store: ScanStore, id: string, raw: unknown, now = new Date()): Promise<SightlineBudget | null> {
  const s = await loadAws(store);
  const list = s.budgets ?? [];
  const idx = list.findIndex((b) => b.id === id);
  if (idx < 0) return null;
  const existing = list[idx]!;
  // Full replace of editable fields; keep id + createdAt (validateBudget would reset createdAt).
  const b: SightlineBudget = { id, ...validateBudget(raw, now), createdAt: existing.createdAt };
  const next = list.slice();
  next[idx] = b;
  await store.saveSetupState("aws", { ...s, budgets: next, updatedAt: now.toISOString() });
  return b;
}

export async function deleteBudget(store: ScanStore, id: string): Promise<boolean> {
  const s = await loadAws(store);
  const list = s.budgets ?? [];
  const next = list.filter((b) => b.id !== id);
  if (next.length === list.length) return false;
  await store.saveSetupState("aws", { ...s, budgets: next, updatedAt: new Date().toISOString() });
  return true;
}

export async function evaluateBudgets(budgets: SightlineBudget[], deps: CostExplorerDeps, now = new Date()): Promise<{ evaluations: BudgetEvaluation[]; source: string; warnings: string[] }> {
  const warnings = new Set<string>();
  let source = "none";
  const evaluations: BudgetEvaluation[] = [];
  const d: CostExplorerDeps = deps.demo ? { ...deps, fixtureLines: fixtureIncidentLines } : deps;
  for (const b of budgets) {
    const { include, also, subtract } = budgetQueries(b, now);
    // Virtual tag scopes: attach the stored rule set server-side (never from the client).
    const inc = await queryCosts(include.vtagId ? await resolveQueryVtag(include) : include, d);
    const add = also ? await queryCosts(also, d) : undefined;
    const sub = subtract ? await queryCosts(subtract, d) : undefined;
    source = inc.source;
    inc.warnings.forEach((w) => warnings.add(w));
    add?.warnings.forEach((w) => warnings.add(w));
    // The AI part is USD; it is only added when the AWS part is in the same currency.
    const addRows = add && (add.currency === inc.currency || !inc.rows.length) ? add.rows : [];
    if (add && addRows !== add.rows && add.rows.length) warnings.add(`Budget "${b.name}": AI spend (${add.currency}) is not added to ${inc.currency} AWS cost; Sightline does not convert currencies.`);
    evaluations.push(evaluateBudget(b, dailyTotals([...inc.rows, ...addRows], sub?.rows), inc.rows.length ? inc.currency : add?.currency ?? inc.currency, now));
  }
  return { evaluations, source, warnings: [...warnings] };
}

/** Demo budgets for the walkthrough (never stored). */
export function demoBudgets(now = new Date()): SightlineBudget[] {
  const at = now.toISOString();
  return [
    { id: "demo-total", name: "Whole AWS bill", amount: 400, alertPercent: 80, scope: { kind: "total", values: [] }, createdAt: at },
    { id: "demo-llm", name: "LLM module (Bedrock + AI vendors)", amount: 30, alertPercent: 80, scope: { kind: "module", values: ["llm"] }, createdAt: at },
    { id: "demo-team-ml", name: "Team ml", amount: 60, alertPercent: 75, scope: { kind: "tag", tagKey: "team", values: ["ml"] }, createdAt: at },
  ];
}
