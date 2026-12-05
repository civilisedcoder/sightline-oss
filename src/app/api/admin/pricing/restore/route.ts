import { getPlatformStore } from "@/lib/platform/store";
import { actorOf, guarded, HttpError, jsonBody } from "@/lib/platform/route-helpers";
import { audit, clientIp } from "@/lib/platform/audit";
import { pricingAdminView } from "@/lib/pricing/admin";
import { restoreVersion } from "@/lib/pricing/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/admin/pricing/restore {"version": "<stored version>" | null}:
 * roll back to one of the last stored price versions, or (null) to the prices
 * bundled with this build (admin, audited). The next scheduled sync activates
 * fresh prices again unless sync is set to off or external.
 */
export const POST = guarded(async (request, p) => {
  const body = (await jsonBody(request)) as { version?: unknown };
  const v = body?.version;
  if (v !== null && (typeof v !== "string" || !/^[0-9TZ:.a-f-]{10,40}$/.test(v))) throw new HttpError(400, "version must be a stored version string or null");
  const store = getPlatformStore();
  await restoreVersion(store, v, new Date());
  await audit({ action: "pricing.restore", actor: actorOf(p), target: v ?? "bundled", outcome: "ok", ip: clientIp(request.headers) }, store);
  return pricingAdminView(store);
}, "Price restore");
