import { getPlatformStore } from "@/lib/platform/store";
import { guarded } from "@/lib/platform/route-helpers";
import { pricingAdminView } from "@/lib/pricing/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/admin/pricing: price sources, active and stored versions, schedule and the last 20 syncs (admin). */
export const GET = guarded(async () => pricingAdminView(getPlatformStore()), "Pricing data");
