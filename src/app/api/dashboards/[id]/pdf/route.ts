import { liveRunner } from "@/lib/allocation/service";
import { pdfResponse } from "@/lib/exports/http";
import { dashboardSnapshot } from "@/lib/exports/snapshot";
import { audit } from "@/lib/platform/audit";
import { getPlatformStore } from "@/lib/platform/store";
import { getDashboard } from "@/lib/reports/store";
import { actorOf, guarded, HttpError, idAfter, isDemoRequest } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/dashboards/<id>/pdf[?demo=1]: every widget's current data as one PDF. */
export const GET = guarded(async (request, principal) => {
  const d = await getDashboard(idAfter(request, "dashboards"));
  if (!d) throw new HttpError(404, "Dashboard not found");
  const demo = isDemoRequest(request);
  const snap = await dashboardSnapshot(d, await liveRunner(demo), getPlatformStore(), new Date(), { demo });
  await audit({ action: "export.pdf", actor: actorOf(principal), target: d.name, details: { kind: "dashboard", id: d.id, widgets: d.widgets.length, demo: snap.demo } });
  return pdfResponse(snap);
}, "Dashboard PDF");
