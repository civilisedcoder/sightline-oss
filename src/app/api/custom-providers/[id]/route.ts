import { deleteProvider, getProvider, updateProvider } from "@/lib/custom-providers/store";
import { handled, providerIdOf } from "@/lib/custom-providers/http";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = guarded(async (request) => {
  const p = await getProvider(providerIdOf(request));
  if (!p) throw new HttpError(404, "Custom provider not found");
  return { provider: p };
}, "Custom provider");

/** PUT: { name?, currency?, description? } (currency is fixed once data is imported). */
export const PUT = guarded(
  (request, principal) =>
    handled(async () => {
      const p = await updateProvider(providerIdOf(request), await jsonBody(request));
      await audit({ action: "config.custom-providers", actor: actorOf(principal), target: p.name, details: { op: "update", id: p.id } });
      return { provider: p };
    }),
  "Custom provider"
);

/** DELETE: remove the provider and all of its imported cost data. */
export const DELETE = guarded(
  (request, principal) =>
    handled(async () => {
      const id = providerIdOf(request);
      const months = await deleteProvider(id);
      if (!months) throw new HttpError(404, "Custom provider not found");
      await audit({ action: "config.custom-providers", actor: actorOf(principal), target: id, details: { op: "delete", monthsCleared: months.length } });
      return { ok: true, monthsCleared: months.length };
    }),
  "Custom provider"
);
