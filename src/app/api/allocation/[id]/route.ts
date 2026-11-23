import { deletePolicy, getPolicy, savePolicy } from "@/lib/allocation/store";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, idAfter, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = guarded(async (request) => {
  const p = await getPolicy(idAfter(request, "allocation"));
  if (!p) throw new HttpError(404, "Allocation policy not found");
  return { policy: p };
}, "Allocation policy");

export const PUT = guarded(async (request, principal) => {
  const p = await savePolicy(await jsonBody(request), principal.email ?? principal.sub, idAfter(request, "allocation"));
  await audit({ action: "config.allocation", actor: actorOf(principal), target: p.name, details: { op: "update", id: p.id, teams: p.teams.length, pools: p.sharedPools.length } });
  return { policy: p };
}, "Allocation policy");

export const DELETE = guarded(async (request, principal) => {
  const id = idAfter(request, "allocation");
  if (!(await deletePolicy(id))) throw new HttpError(404, "Allocation policy not found");
  await audit({ action: "config.allocation", actor: actorOf(principal), target: id, details: { op: "delete" } });
  return { ok: true };
}, "Allocation policy");
