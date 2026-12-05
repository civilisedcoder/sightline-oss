import type { PricingStamp } from "@/lib/pricing/types";

/** "prices as of …" next to savings: which list-price version a scan used. */
export function PricesAsOf({ pricing }: { pricing?: PricingStamp }) {
  if (!pricing) return null;
  const label = pricing.source === "synced" ? `AWS list prices as of ${pricing.asOf}` : `list prices as of ${pricing.asOf} (bundled)`;
  return (
    <span className="prices-as-of-inline" data-testid="prices-as-of" title={`Price version ${pricing.version}`}>
      {" "}
      · {label}
    </span>
  );
}
