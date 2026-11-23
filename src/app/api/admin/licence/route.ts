import { guarded } from "@/lib/platform/route-helpers";
import { EE_CATALOG, EE_FEATURES } from "@/lib/licensing/features";
import { licenceStatus } from "@/lib/licensing/gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/licence: licence state and which enterprise features it
 * enables. Never returns the licence key itself.
 */
export const GET = guarded(async () => {
  const s = await licenceStatus();
  return {
    licence: s,
    features: EE_FEATURES.map((f) => ({ id: f, name: EE_CATALOG[f].name, summary: EE_CATALOG[f].summary, enabled: s.features.includes(f) })),
  };
}, "Licence status");
