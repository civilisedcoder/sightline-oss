import { createUser, listUsers, publicUser } from "@/lib/auth/users";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/admin/users: local accounts (never password hashes). */
export const GET = guarded(async () => ({ users: (await listUsers()).map(publicUser) }), "Users");

/** POST /api/admin/users: { email, name?, role, password, mustChangePassword? }. */
export const POST = guarded(async (request, principal) => {
  const u = await createUser(await jsonBody(request), principal.email ?? principal.sub);
  await audit({ action: "user.created", actor: actorOf(principal), target: u.email, details: { id: u.id, role: u.role } });
  return { user: u };
}, "Users");
