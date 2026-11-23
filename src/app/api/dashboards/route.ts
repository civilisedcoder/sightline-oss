import { listDashboards, saveDashboard } from "@/lib/reports/store";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = guarded(async () => ({ dashboards: await listDashboards() }), "Dashboards");

/** POST /api/dashboards: { name, widgets: [{ kind: report|unit-cost|showback, ... }] }. */
export const POST = guarded(async (request, principal) => {
  const d = await saveDashboard(await jsonBody(request), principal.email ?? principal.sub);
  await audit({ action: "config.dashboards", actor: actorOf(principal), target: d.name, details: { op: "create", id: d.id, widgets: d.widgets.length } });
  return { dashboard: d };
}, "Dashboards");
