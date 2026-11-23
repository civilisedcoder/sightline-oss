import { deleteDashboard, getDashboard, saveDashboard } from "@/lib/reports/store";
import { revokeDashboardShares } from "@/lib/exports/shares";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, idAfter, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = guarded(async (request) => {
  const d = await getDashboard(idAfter(request, "dashboards"));
  if (!d) throw new HttpError(404, "Dashboard not found");
  return { dashboard: d };
}, "Dashboard");

export const PUT = guarded(async (request, principal) => {
  const d = await saveDashboard(await jsonBody(request), principal.email ?? principal.sub, idAfter(request, "dashboards"));
  await audit({ action: "config.dashboards", actor: actorOf(principal), target: d.name, details: { op: "update", id: d.id, widgets: d.widgets.length } });
  return { dashboard: d };
}, "Dashboard");

export const DELETE = guarded(async (request, principal) => {
  const id = idAfter(request, "dashboards");
  if (!(await deleteDashboard(id))) throw new HttpError(404, "Dashboard not found");
  // Share links die with their dashboard (resolveShare also checks the dashboard exists).
  const revoked = await revokeDashboardShares(id, principal.email ?? principal.sub);
  await audit({ action: "config.dashboards", actor: actorOf(principal), target: id, details: { op: "delete", sharesRevoked: revoked } });
  return { ok: true };
}, "Dashboard");
