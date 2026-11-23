/**
 * Imported custom-provider lines as cost-query input. queryCosts evaluates
 * them in memory with the same filter, group-by and virtual tag semantics as
 * the CUR SQL (src/lib/cost-data/attrs.ts), so they sit alongside AWS in the
 * cost explorer, saved reports, dashboards, budgets, virtual tags, showback
 * and unit costs.
 */
import type { LineAttrs } from "@/lib/allocation/virtual-tags";
import { billingPeriods } from "@/lib/cost-data/cur-sql";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { listProviders, readMonth } from "./store";

export interface CustomCostLine {
  attrs: LineAttrs & { provider: string };
  /** FOCUS BilledCost (unblended / net unblended). */
  billed: number;
  /** FOCUS EffectiveCost (amortized / net amortized). */
  effective: number;
  currency: string;
}

export interface CustomCostSource {
  /** Lines with dates in [start, end) for every provider (filtering by date happens in the aggregator too). */
  lines(start: string, end: string): Promise<CustomCostLine[]>;
}

export function customCostSource(store: PlatformStore = getPlatformStore()): CustomCostSource {
  return {
    async lines(start, end) {
      const providers = await listProviders(store);
      if (!providers.length) return [];
      const periods = billingPeriods(start, end);
      const out: CustomCostLine[] = [];
      for (const p of providers) {
        // Bought through AWS Marketplace: already a line on the AWS bill.
        if (p.excludeFromCosts) continue;
        for (const month of periods) {
          if (!p.months[month]) continue;
          for (const [date, service, account, region, usage_type, resource_id, tags, billed, effective] of await readMonth(p.id, month, store)) {
            if (date < start || date >= end) continue;
            out.push({ attrs: { date, service, account, region, usage_type, resource_id, tags, provider: p.name }, billed, effective, currency: p.currency });
          }
        }
      }
      return out;
    },
  };
}
