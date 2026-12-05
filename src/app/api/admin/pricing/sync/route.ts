import { NextResponse } from "next/server";
import { getPlatformStore } from "@/lib/platform/store";
import { guarded } from "@/lib/platform/route-helpers";
import { pricingConfig } from "@/lib/pricing/config";
import { runPricingSync } from "@/lib/pricing/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/admin/pricing/sync: start a price sync now (admin). Returns 202
 * at once; poll GET /api/admin/pricing (running → false) for the result.
 * Refused when SIGHTLINE_PRICING_SYNC=off.
 */
export const POST = guarded(async (_r, p) => {
  const config = pricingConfig();
  if (config.mode === "off") return NextResponse.json({ error: "Price sync is off", detail: "SIGHTLINE_PRICING_SYNC=off: this deployment uses the prices bundled with its version." }, { status: 409 });
  void runPricingSync({ store: getPlatformStore(), config, trigger: "manual", actor: p.sub }).catch(() => undefined);
  return NextResponse.json({ started: true }, { status: 202 });
}, "Price sync");
