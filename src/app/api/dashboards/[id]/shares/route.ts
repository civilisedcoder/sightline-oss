import { publicBaseUrl } from "@/lib/auth/base-url";
import { liveRunner } from "@/lib/allocation/service";
import { createShare, listShares } from "@/lib/exports/shares";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, idAfter, isDemoRequest, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/dashboards/<id>/shares: the dashboard's share links (never the tokens). */
export const GET = guarded(async (request) => ({ shares: await listShares(idAfter(request, "dashboards")) }), "Share links");

/**
 * POST /api/dashboards/<id>/shares { expiresInDays?: 1-90 (30), includeNotes?: false }:
 * snapshot the dashboard and return its link. The URL is shown once.
 */
export const POST = guarded(async (request, principal) => {
  const id = idAfter(request, "dashboards");
  const demo = isDemoRequest(request);
  const { share, token } = await createShare(id, await jsonBody(request), principal.email ?? principal.sub, { run: await liveRunner(demo), demo });
  await audit({ action: "share.created", actor: actorOf(principal), target: id, details: { share: share.id, expiresAt: share.expiresAt, includeNotes: share.includeNotes, demo: share.demo } });
  return { share, url: `${publicBaseUrl(request)}/share/${token}` };
}, "Share link");
