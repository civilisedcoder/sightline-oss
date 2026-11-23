import { liveRunner } from "@/lib/allocation/service";
import { refreshShare, revokeShare } from "@/lib/exports/shares";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, idAfter, isDemoRequest } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PUT /api/dashboards/<id>/shares/<shareId>: regenerate the snapshot (same link, same expiry). */
export const PUT = guarded(async (request, principal) => {
  const id = idAfter(request, "dashboards");
  const shareId = idAfter(request, "shares");
  const demo = isDemoRequest(request);
  const share = await refreshShare(shareId, id, { run: await liveRunner(demo), demo });
  await audit({ action: "share.refreshed", actor: actorOf(principal), target: id, details: { share: shareId, demo: share.demo } });
  return { share };
}, "Share link");

/** DELETE /api/dashboards/<id>/shares/<shareId>: revoke now; the snapshot is deleted. */
export const DELETE = guarded(async (request, principal) => {
  const id = idAfter(request, "dashboards");
  const shareId = idAfter(request, "shares");
  const share = await revokeShare(shareId, id, principal.email ?? principal.sub);
  await audit({ action: "share.revoked", actor: actorOf(principal), target: id, details: { share: shareId } });
  return { share };
}, "Share link");
