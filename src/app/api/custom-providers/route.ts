import { createProvider, listProviders } from "@/lib/custom-providers/store";
import { handled } from "@/lib/custom-providers/http";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/custom-providers: imported custom providers with per-month totals. */
export const GET = guarded(async () => ({ providers: await listProviders() }), "Custom providers");

/** POST /api/custom-providers: { name, currency (ISO 4217), description? }. */
export const POST = guarded(
  (request, principal) =>
    handled(async () => {
      const p = await createProvider(await jsonBody(request), principal.email ?? principal.sub);
      await audit({ action: "config.custom-providers", actor: actorOf(principal), target: p.name, details: { op: "create", id: p.id, currency: p.currency } });
      return { provider: p };
    }),
  "Custom providers"
);
