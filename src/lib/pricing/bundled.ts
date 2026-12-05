/**
 * The prices compiled into this build (src/lib/billing/*, src/lib/llm-prices,
 * src/lib/ai-spend/pricing), flattened into SKU keys. They are the baseline
 * and the fallback: a synced price wins only where it exists.
 *
 * Built lazily so the billing modules (which import the lookup layer) finish
 * evaluating before their tables are read.
 */
import { EBS_USD_PER_GB_MONTH, EC2_ON_DEMAND_LINUX_USD_PER_HOUR, GP3_PERFORMANCE_USD } from "@/lib/billing/ec2-prices";
import { VERIFIED_SERVICE_PRICES_USD } from "@/lib/billing/service-prices";
import { BUNDLED_RDS_INSTANCE, EBS_PIOPS_USD, NAT_GATEWAY_USD, RDS_STORAGE_EXTRAS_USD } from "@/lib/billing/plan-cost-prices";
import { K } from "./keys";

/** Date the bundled AWS tables were last checked against the Price List. */
export const BUNDLED_AS_OF = "2026-11-02";
export const BUNDLED_VERSION = `bundled-${BUNDLED_AS_OF}`;

let flat: Readonly<Record<string, number>> | null = null;

function flatten(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [r, types] of Object.entries(EC2_ON_DEMAND_LINUX_USD_PER_HOUR)) for (const [t, v] of Object.entries(types)) out[K.ec2(r, t)] = v;
  for (const [r, vols] of Object.entries(EBS_USD_PER_GB_MONTH)) for (const [t, v] of Object.entries(vols)) out[K.ebs(r, t)] = v;
  for (const [r, p] of Object.entries(GP3_PERFORMANCE_USD)) {
    out[K.gp3Iops(r)] = p.perIopsMonth;
    out[K.gp3MiBps(r)] = p.perMiBpsMonth;
  }
  for (const [r, p] of Object.entries(EBS_PIOPS_USD))
    for (const vol of ["io1", "io2"] as const) for (const t of p[vol]) out[K.ebsPiops(r, vol, Number.isFinite(t.upTo) ? t.upTo : "inf")] = t.perIopsMonth;
  for (const [r, p] of Object.entries(NAT_GATEWAY_USD)) {
    out[K.natHour(r)] = p.perHour;
    out[K.natGb(r)] = p.perGbProcessed;
  }
  for (const [r, p] of Object.entries(VERIFIED_SERVICE_PRICES_USD))
    for (const [f, v] of Object.entries(p)) {
      if (typeof v === "number") out[K.svc(r, f)] = v;
      else for (const [sub, n] of Object.entries(v as Record<string, number>)) out[K.svc(r, `${f}.${sub}`)] = n;
    }
  for (const [r, p] of Object.entries(RDS_STORAGE_EXTRAS_USD))
    for (const dep of ["single", "multi"] as const) for (const [f, v] of Object.entries(p[dep])) out[K.rdsExtra(r, dep, f)] = v;
  for (const [r, engines] of Object.entries(BUNDLED_RDS_INSTANCE))
    for (const [e, deps] of Object.entries(engines))
      for (const dep of ["single", "multi"] as const) for (const [c, v] of Object.entries(deps[dep] ?? {})) out[K.rdsInstance(r, e, dep, c)] = v;
  return out;
}

/** Bundled AWS prices by SKU key. */
export function bundledPrices(): Readonly<Record<string, number>> {
  return (flat ??= Object.freeze(flatten()));
}

/** Regions with any bundled AWS price. */
export function bundledRegions(): string[] {
  return [...new Set(Object.keys(bundledPrices()).map((k) => k.split(":")[2]!))].sort();
}
