import { addAnnotation, listAnnotations } from "@/lib/reports/annotations";
import { getReport } from "@/lib/reports/store";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, idAfter, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function reportId(request: Request) {
  const id = idAfter(request, "reports");
  if (!(await getReport(id))) throw new HttpError(404, "Report not found");
  return id;
}

/** GET /api/reports/<id>/annotations: the report's dated notes, oldest first. */
export const GET = guarded(async (request) => ({ annotations: await listAnnotations(await reportId(request)) }), "Report notes");

/** POST /api/reports/<id>/annotations { date: YYYY-MM-DD, text }. */
export const POST = guarded(async (request, principal) => {
  const id = await reportId(request);
  const a = await addAnnotation(id, await jsonBody(request), principal.email ?? principal.sub);
  await audit({ action: "config.reports", actor: actorOf(principal), target: id, details: { op: "annotate", annotationId: a.id, date: a.date } });
  return { annotation: a };
}, "Report notes");
