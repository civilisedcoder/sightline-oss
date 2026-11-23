import { liveRunner } from "@/lib/allocation/service";
import { pdfResponse } from "@/lib/exports/http";
import { reportSnapshot } from "@/lib/exports/snapshot";
import { audit } from "@/lib/platform/audit";
import { getPlatformStore } from "@/lib/platform/store";
import { getReport } from "@/lib/reports/store";
import { actorOf, guarded, HttpError, idAfter, isDemoRequest } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/reports/<id>/pdf[?demo=1]: the report's current data (with forecast and notes) as a PDF. */
export const GET = guarded(async (request, principal) => {
  const rep = await getReport(idAfter(request, "reports"));
  if (!rep) throw new HttpError(404, "Report not found");
  const snap = await reportSnapshot(rep, await liveRunner(isDemoRequest(request)), getPlatformStore(), new Date());
  await audit({ action: "export.pdf", actor: actorOf(principal), target: rep.name, details: { kind: "report", id: rep.id, demo: snap.demo } });
  return pdfResponse(snap);
}, "Report PDF");
