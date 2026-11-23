import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError } from "@/lib/platform/route-helpers";
import { revokeApiKey } from "@/lib/public-api/keys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE /api/admin/api-keys/<id>: revoke at once (kept for the audit trail). */
export const DELETE = guarded(async (request, principal) => {
  const id = new URL(request.url).pathname.split("/").pop() ?? "";
  if (!/^[0-9a-f]{16}$/.test(id)) throw new HttpError(400, "Invalid id");
  const k = await revokeApiKey(id);
  if (!k) throw new HttpError(404, "No such key");
  await audit({ action: "config.api-keys", actor: actorOf(principal), target: k.name, details: { op: "revoke", id } });
  return { record: k };
}, "API keys");
