import { listReports, saveReport } from "@/lib/reports/store";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = guarded(async () => ({ reports: await listReports() }), "Reports");

/** POST /api/reports: save a cost explorer view { name, params, range, chart?, schedule? }. */
export const POST = guarded(async (request, principal) => {
  const r = await saveReport(await jsonBody(request), principal.email ?? principal.sub);
  await audit({ action: "config.reports", actor: actorOf(principal), target: r.name, details: { op: "create", id: r.id, scheduled: Boolean(r.schedule) } });
  return { report: r };
}, "Reports");
