import { publicBaseUrl } from "@/lib/auth/base-url";
import { liveRunner } from "@/lib/allocation/service";
import { sendReport } from "@/lib/reports/send";
import { getReport } from "@/lib/reports/store";
import { audit } from "@/lib/platform/audit";
import { getPlatformStore } from "@/lib/platform/store";
import { actorOf, guarded, HttpError, idAfter } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/reports/<id>/send: send the report now to its schedule's
 * channels (a person clicked "Send now"). Rate limits still apply.
 */
export const POST = guarded(async (request, principal) => {
  const rep = await getReport(idAfter(request, "reports"));
  if (!rep) throw new HttpError(404, "Report not found");
  if (!rep.schedule?.channelIds.length) throw new HttpError(400, "Add a schedule with at least one channel first");
  const now = new Date();
  const summary = await sendReport(rep, { run: await liveRunner(false), store: getPlatformStore(), send: { fetch }, now, base: publicBaseUrl(request), key: `report:${rep.id}:manual:${now.toISOString()}`, actor: { sub: principal.sub, via: principal.via } });
  await audit({ action: "report.sent", actor: actorOf(principal), target: rep.name, outcome: summary.failed ? "error" : "ok", details: { id: rep.id, sent: summary.sent, failed: summary.failed, rateLimited: summary.rateLimited } });
  return summary;
}, "Send report");
