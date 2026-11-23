import { deleteUser, updateUser } from "@/lib/auth/users";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, idAfter, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/admin/users/<id>: { name?, role?, disabled?, password? (reset) }. */
export const PATCH = guarded(async (request, principal) => {
  const body = (await jsonBody(request)) as Record<string, unknown>;
  const u = await updateUser(idAfter(request, "users"), body, { selfSub: principal.sub });
  await audit({ action: body.password ? "user.password" : "user.updated", actor: actorOf(principal), target: u.email, details: { id: u.id, role: u.role, disabled: u.disabled, reset: Boolean(body.password) } });
  return { user: u };
}, "User");

export const DELETE = guarded(async (request, principal) => {
  const id = idAfter(request, "users");
  if (!(await deleteUser(id, { selfSub: principal.sub }))) throw new HttpError(404, "User not found");
  await audit({ action: "user.deleted", actor: actorOf(principal), target: id });
  return { ok: true };
}, "User");
