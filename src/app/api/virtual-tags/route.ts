import { listVirtualTags, saveVirtualTag } from "@/lib/allocation/store";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/virtual-tags: all virtual tags with their ordered rules. */
export const GET = guarded(async () => ({ virtualTags: await listVirtualTags() }), "Virtual tags");

/** POST /api/virtual-tags: create { key, defaultValue?, backfill?, effectiveFrom?, rules: [{ value, conditions }] }. */
export const POST = guarded(async (request, principal) => {
  const vt = await saveVirtualTag(await jsonBody(request), principal.email ?? principal.sub);
  await audit({ action: "config.virtual-tags", actor: actorOf(principal), target: vt.key, details: { op: "create", id: vt.id, rules: vt.rules.length } });
  return { virtualTag: vt };
}, "Virtual tags");
