import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, jsonBody } from "@/lib/platform/route-helpers";
import { API_SCOPES, ApiKeyError, createApiKey, listApiKeys } from "@/lib/public-api/keys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/admin/api-keys: keys (never the secret or its hash). */
export const GET = guarded(async () => ({ keys: (await listApiKeys()).reverse(), scopes: API_SCOPES }), "API keys");

/** POST /api/admin/api-keys { name, scopes[], expiresInDays? }: the plaintext key is returned once. */
export const POST = guarded(async (request, principal) => {
  try {
    const { key, record } = await createApiKey(await jsonBody(request), principal.email ?? principal.sub);
    await audit({ action: "config.api-keys", actor: actorOf(principal), target: record.name, details: { op: "create", id: record.id, scopes: record.scopes.join(","), expires: record.expiresAt ?? "never" } });
    return { key, record };
  } catch (e) {
    if (e instanceof ApiKeyError) throw new HttpError(400, e.message);
    throw e;
  }
}, "API keys");
