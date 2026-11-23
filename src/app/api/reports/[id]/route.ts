import { liveRunner } from "@/lib/allocation/service";
import { runReport } from "@/lib/reports/send";
import { reportForecast } from "@/lib/reports/forecast";
import { listAnnotations } from "@/lib/reports/annotations";
import { deleteReport, getReport, saveReport } from "@/lib/reports/store";
import { audit } from "@/lib/platform/audit";
import { getPlatformStore } from "@/lib/platform/store";
import { actorOf, guarded, HttpError, idAfter, isDemoRequest, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/reports/<id>[?run=1&demo=1]: the saved view, and with run=1 its current data, forecast (when enabled) and notes. */
export const GET = guarded(async (request) => {
  const r = await getReport(idAfter(request, "reports"));
  if (!r) throw new HttpError(404, "Report not found");
  if (new URL(request.url).searchParams.get("run") !== "1") return { report: r };
  const run = await liveRunner(isDemoRequest(request));
  const store = getPlatformStore();
  const now = new Date();
  const [result, forecast, annotations] = await Promise.all([runReport(r, run, store, now), reportForecast(r, run, store, now), listAnnotations(r.id, store)]);
  return { report: r, result, forecast, annotations };
}, "Report");

export const PUT = guarded(async (request, principal) => {
  const r = await saveReport(await jsonBody(request), principal.email ?? principal.sub, idAfter(request, "reports"));
  await audit({ action: "config.reports", actor: actorOf(principal), target: r.name, details: { op: "update", id: r.id, scheduled: Boolean(r.schedule) } });
  return { report: r };
}, "Report");

export const DELETE = guarded(async (request, principal) => {
  const id = idAfter(request, "reports");
  if (!(await deleteReport(id))) throw new HttpError(404, "Report not found");
  await audit({ action: "config.reports", actor: actorOf(principal), target: id, details: { op: "delete" } });
  return { ok: true };
}, "Report");
