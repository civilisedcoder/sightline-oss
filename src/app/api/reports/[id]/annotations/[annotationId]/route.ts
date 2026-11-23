import { deleteAnnotation } from "@/lib/reports/annotations";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, idAfter } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE /api/reports/<id>/annotations/<annotationId>. */
export const DELETE = guarded(async (request, principal) => {
  const id = idAfter(request, "reports");
  const annotationId = idAfter(request, "annotations");
  const gone = await deleteAnnotation(id, annotationId);
  if (!gone) throw new HttpError(404, "Note not found");
  await audit({ action: "config.reports", actor: actorOf(principal), target: id, details: { op: "delete-annotation", annotationId, date: gone.date } });
  return { ok: true };
}, "Report notes");
