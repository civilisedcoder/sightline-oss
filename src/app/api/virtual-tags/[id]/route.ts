import { deleteVirtualTag, getVirtualTag, saveVirtualTag } from "@/lib/allocation/store";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, idAfter, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = guarded(async (request) => {
  const vt = await getVirtualTag(idAfter(request, "virtual-tags"));
  if (!vt) throw new HttpError(404, "Virtual tag not found");
  return { virtualTag: vt };
}, "Virtual tag");

/** PUT: replace key, default, backfill and the ordered rules (order = precedence). */
export const PUT = guarded(async (request, principal) => {
  const vt = await saveVirtualTag(await jsonBody(request), principal.email ?? principal.sub, idAfter(request, "virtual-tags"));
  await audit({ action: "config.virtual-tags", actor: actorOf(principal), target: vt.key, details: { op: "update", id: vt.id, rules: vt.rules.length, backfill: vt.backfill } });
  return { virtualTag: vt };
}, "Virtual tag");

export const DELETE = guarded(async (request, principal) => {
  const id = idAfter(request, "virtual-tags");
  if (!(await deleteVirtualTag(id))) throw new HttpError(404, "Virtual tag not found");
  await audit({ action: "config.virtual-tags", actor: actorOf(principal), target: id, details: { op: "delete" } });
  return { ok: true };
}, "Virtual tag");
