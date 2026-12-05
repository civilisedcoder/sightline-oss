/**
 * Price a `terraform show -json` plan: before/after monthly cost of every
 * changed resource, the delta, and project totals, in the display currency.
 * Pure function of the plan JSON and options (no network, no AWS calls).
 */
import { pricingStamp } from "@/lib/pricing/active";
import { FREE_AWS_TYPES, FREE_PROVIDERS, PRICERS, retentionLabel } from "./pricers";
import { StateView } from "./state";
import type { ChangeAction, PlanConfigModule, PlanCostOptions, PlanCostReport, PlanResourceChange, PriceOutcome, ResourceEstimate, TerraformPlanJson } from "./types";

export class PlanCostError extends Error {}

export function changeAction(actions: string[]): ChangeAction {
  const a = [...actions].sort().join(",");
  if (a === "create,delete") return "replace";
  if (a === "create") return "create";
  if (a === "delete") return "delete";
  if (a === "update") return "update";
  return "no-op"; // no-op, read, forget (state-only removal: nothing is destroyed)
}

const AZ = /^([a-z]{2}(?:-gov)?-[a-z]+-\d+)[a-z]$/;
const ARN_REGION = /^arn:aws[a-z-]*:[a-z0-9-]+:([a-z]{2}(?:-gov)?-[a-z]+-\d+):/;

/** Region from the resource's own attributes (AZ or ARN), when it shows one. */
function regionFromState(rc: PlanResourceChange): string | undefined | null {
  for (const side of [rc.change.after, rc.change.before]) {
    if (!side) continue;
    const az = side["availability_zone"];
    if (typeof az === "string" && az) {
      const m = AZ.exec(az);
      // A Local Zone / Wavelength / Outpost AZ: prices differ, so refuse rather than use the parent region.
      return m ? m[1] : null;
    }
    const arn = side["arn"];
    if (typeof arn === "string") {
      const m = ARN_REGION.exec(arn);
      if (m) return m[1];
    }
  }
  return undefined;
}

/** Config address (no instance keys) → provider_config_key, walking module calls. */
function providerKeys(mod: PlanConfigModule | undefined, prefix: string, out: Map<string, string>) {
  if (!mod) return out;
  for (const r of mod.resources ?? []) if (r.address && r.provider_config_key) out.set(prefix + r.address, r.provider_config_key);
  for (const [name, call] of Object.entries(mod.module_calls ?? {})) providerKeys(call.module, `${prefix}module.${name}.`, out);
  return out;
}

function stripIndices(address: string): string {
  return address.replace(/\[(?:"(?:[^"\\]|\\.)*"|[^\]]*)\]/g, "");
}

interface PlanWithVariables extends TerraformPlanJson {
  variables?: Record<string, { value?: unknown }>;
}

/** Region configured on each AWS provider block, when it is a constant or a root variable. */
function providerRegions(plan: PlanWithVariables): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, cfg] of Object.entries(plan.configuration?.provider_config ?? {})) {
    if ((cfg.name ?? "") !== "aws") continue;
    const expr = cfg.expressions?.["region"] as { constant_value?: unknown; references?: string[] } | undefined;
    let region: unknown = expr?.constant_value;
    // Only root-module providers can resolve var.* against the plan's root variables.
    const ref = expr?.references?.find((r) => r.startsWith("var."));
    if (region === undefined && ref && !key.includes(":")) region = plan.variables?.[ref.slice(4)]?.value;
    if (typeof region === "string" && region) out.set(key, region);
  }
  return out;
}

function isFreeProvider(providerName: string | undefined): boolean {
  return !!providerName && FREE_PROVIDERS.some((p) => providerName.endsWith(p));
}

function isAwsProvider(providerName: string | undefined): boolean {
  return !providerName || /(^|\/)hashicorp\/aws$/.test(providerName);
}

function priceSide(rc: PlanResourceChange, side: "before" | "after", region: string | undefined, regionRefused: boolean): PriceOutcome {
  if (isFreeProvider(rc.provider_name)) return { kind: "free" };
  if (!isAwsProvider(rc.provider_name)) return { kind: "unpriced", reason: `provider ${rc.provider_name} is not priced` };
  if (FREE_AWS_TYPES.has(rc.type)) return { kind: "free" };
  const pricer = PRICERS[rc.type];
  if (!pricer) return { kind: "unpriced", reason: `${rc.type} is not priced by Sightline yet` };
  const view = StateView.of(rc, side);
  if (!view) return { kind: "unpriced", reason: "no attribute values in the plan" };
  if (regionRefused) return { kind: "unpriced", reason: "Local Zone, Wavelength or Outpost placement is not priced" };
  return pricer(view, region);
}

const usdOf = (o: PriceOutcome | undefined): number | undefined => (!o ? 0 : o.kind === "priced" ? o.monthlyUsd : o.kind === "free" ? 0 : undefined);

function describe(rc: PlanResourceChange, before?: PriceOutcome, after?: PriceOutcome): string[] {
  const notes: string[] = [];
  const b = StateView.of(rc, "before");
  const a = StateView.of(rc, "after");
  const diff = (attr: string, label: string, fmt: (v: string | number | undefined) => string = (v) => String(v ?? "unset")) => {
    if (!b || !a) return;
    const bv = b.get(attr);
    const av = a.get(attr);
    if (bv.status === "sensitive" || av.status === "sensitive") return;
    const x = bv.status === "known" ? (bv.value as string | number) : undefined;
    const y = av.status === "known" ? (av.value as string | number) : av.status === "unknown" ? "(known after apply)" : undefined;
    if (String(x) !== String(y)) notes.push(`${label}: ${fmt(x)} → ${fmt(y)}`);
  };
  switch (rc.type) {
    case "aws_instance": diff("instance_type", "instance type"); break;
    case "aws_ebs_volume": diff("type", "type"); diff("size", "size (GB)"); diff("iops", "IOPS"); diff("throughput", "throughput (MiB/s)"); break;
    case "aws_db_instance": diff("instance_class", "class"); diff("multi_az", "Multi-AZ"); diff("storage_type", "storage"); diff("allocated_storage", "storage (GB)"); diff("iops", "IOPS"); break;
    case "aws_cloudwatch_log_group": {
      diff("retention_in_days", "retention", (v) => (v === "(known after apply)" ? String(v) : retentionLabel(typeof v === "number" ? v : Number(v) || undefined)));
      if (!b && a) notes.push(`retention ${retentionLabel(a.num("retention_in_days"))}`);
      break;
    }
  }
  for (const o of [before, after]) {
    if (o?.kind === "unpriced" && !notes.includes(o.reason)) notes.push(o.reason);
  }
  if (rc.type === "aws_cloudwatch_log_group" && b && a) {
    const bd = b.num("retention_in_days") || Infinity;
    const ad = a.num("retention_in_days") || Infinity;
    if (ad < bd) notes.push("shorter retention: stored-log cost falls; the amount depends on stored volume");
    else if (ad > bd) notes.push("longer retention: stored-log cost rises; the amount depends on stored volume");
  }
  const usage = after?.kind === "usage" ? after : before?.kind === "usage" ? before : undefined;
  if (usage) notes.push(`usage-based: ${usage.note}`);
  return notes;
}

export function estimatePlanCost(plan: TerraformPlanJson, opts: PlanCostOptions): PlanCostReport {
  if (!plan || typeof plan !== "object" || !Array.isArray(plan.resource_changes)) {
    throw new PlanCostError("input is not `terraform show -json <planfile>` output (no resource_changes array)");
  }
  const currency = (opts.currency || "USD").toUpperCase();
  let fxRate = 1;
  if (currency !== "USD") {
    if (!opts.fxRate || !Number.isFinite(opts.fxRate) || opts.fxRate <= 0) {
      throw new PlanCostError(`currency ${currency} needs fx-rate (units of ${currency} per 1 USD); AWS list prices are published in USD`);
    }
    fxRate = opts.fxRate;
  }
  const keys = providerKeys(plan.configuration?.root_module, "", new Map());
  const regionsByKey = providerRegions(plan as PlanWithVariables);
  const warnings: string[] = [];
  const changes: ResourceEstimate[] = [];
  const regions = new Set<string>();
  let projectBefore = 0, projectAfter = 0, unpricedResources = 0;

  for (const rc of plan.resource_changes) {
    if (rc.mode === "data" || !rc.change || !Array.isArray(rc.change.actions)) continue;
    const action = changeAction(rc.change.actions);
    const fromState = regionFromState(rc);
    const key = keys.get(stripIndices(rc.address));
    // A provider block we know about wins; an unknown key (inherited provider) falls back to the only AWS region configured.
    const known = key !== undefined && plan.configuration?.provider_config?.[key] !== undefined;
    const single = regionsByKey.size === 1 ? [...regionsByKey.values()][0] : undefined;
    const region = fromState ?? (known ? regionsByKey.get(key!) : single) ?? opts.defaultRegion;
    const refused = fromState === null;

    const before = action === "create" ? undefined : priceSide(rc, "before", region, refused);
    const after = action === "delete" ? undefined : priceSide(rc, action === "no-op" && !rc.change.after ? "before" : "after", region, refused);
    const bUsd = usdOf(before);
    const aUsd = usdOf(after);
    const isCosted = (o?: PriceOutcome) => !!o && (o.kind === "priced" || o.kind === "unpriced" || o.kind === "usage");
    if ([before, after].some((o) => o && (o.kind === "unpriced" || o.kind === "usage"))) unpricedResources++;
    // Project totals only count resources priced on every side they have, so an
    // unpriced "after" never shows up as a fall in cost.
    if (bUsd !== undefined && aUsd !== undefined) {
      if (action !== "create") projectBefore += bUsd;
      if (action !== "delete") projectAfter += action === "no-op" && !rc.change.after ? bUsd : aUsd;
    }
    if (region && (isCosted(before) || isCosted(after))) regions.add(region);
    if (action === "no-op") continue;

    const est: ResourceEstimate = { address: rc.address, type: rc.type, action, region, before, after, notes: describe(rc, before, after) };
    if (bUsd !== undefined && aUsd !== undefined) {
      est.beforeMonthly = bUsd * fxRate;
      est.afterMonthly = aUsd * fxRate;
      est.deltaMonthly = (aUsd - bUsd) * fxRate;
      const confs = [before, after].map((o) => (o?.kind === "priced" ? o.confidence : undefined)).filter(Boolean);
      if (confs.length) est.confidence = confs.includes("medium") ? "medium" : "high";
    }
    changes.push(est);
  }

  const pricedChanges = changes.filter((c) => c.deltaMonthly !== undefined);
  const sum = (f: (c: ResourceEstimate) => number) => pricedChanges.reduce((a, c) => a + f(c), 0);
  if (!plan.resource_changes.length) warnings.push("The plan has no resource changes.");
  return {
    currency,
    fxRate,
    changes,
    beforeMonthly: sum((c) => c.beforeMonthly ?? 0),
    afterMonthly: sum((c) => c.afterMonthly ?? 0),
    deltaMonthly: sum((c) => c.deltaMonthly ?? 0),
    projectBeforeMonthly: projectBefore * fxRate,
    projectAfterMonthly: projectAfter * fxRate,
    unpricedChanges: changes.filter((c) => c.deltaMonthly === undefined).length,
    unpricedResources,
    regions: [...regions].sort(),
    terraformVersion: plan.terraform_version,
    warnings,
    pricing: pricingStamp(),
  };
}
