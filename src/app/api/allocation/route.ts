import { listPolicies, savePolicy } from "@/lib/allocation/store";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = guarded(async () => ({ policies: await listPolicies() }), "Allocation policies");

/** POST /api/allocation: { name, vtagId, teams: [{ value, costCentre?, owner? }], sharedPools: [...] }. */
export const POST = guarded(async (request, principal) => {
  const p = await savePolicy(await jsonBody(request), principal.email ?? principal.sub);
  await audit({ action: "config.allocation", actor: actorOf(principal), target: p.name, details: { op: "create", id: p.id, teams: p.teams.length, pools: p.sharedPools.length } });
  return { policy: p };
}, "Allocation policies");
