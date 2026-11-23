import { deleteMetric, getMetric, saveMetric } from "@/lib/unit-costs/store";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, idAfter, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = guarded(async (request) => {
  const m = await getMetric(idAfter(request, "unit-metrics"));
  if (!m) throw new HttpError(404, "Unit metric not found");
  return { metric: m };
}, "Unit metric");

export const PUT = guarded(async (request, principal) => {
  const m = await saveMetric(await jsonBody(request), principal.email ?? principal.sub, idAfter(request, "unit-metrics"));
  await audit({ action: "config.unit-metrics", actor: actorOf(principal), target: m.name, details: { op: "update", id: m.id, source: m.source } });
  return { metric: m };
}, "Unit metric");

export const DELETE = guarded(async (request, principal) => {
  const id = idAfter(request, "unit-metrics");
  if (!(await deleteMetric(id))) throw new HttpError(404, "Unit metric not found");
  await audit({ action: "config.unit-metrics", actor: actorOf(principal), target: id, details: { op: "delete" } });
  return { ok: true };
}, "Unit metric");
