import { customProviderById, removeCustomProvider, writeCustomProvider } from "@/lib/public-api/data";
import { apiIdAfter, apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/custom-providers/<id> (custom-providers:read). */
export const GET = apiKeyHandler("custom-providers:read", (request) => customProviderById(apiIdAfter(request, "custom-providers")), "custom provider");

/** PUT /api/v1/custom-providers/<id> (custom-providers:write): currency is locked once data is imported. */
export const PUT = apiKeyHandler("custom-providers:write", async (request, key) => writeCustomProvider(await apiJsonBody(request), key, apiIdAfter(request, "custom-providers")), "custom provider");

/** DELETE /api/v1/custom-providers/<id> (custom-providers:write): removes the provider and all of its imported cost data. */
export const DELETE = apiKeyHandler("custom-providers:write", (request, key) => removeCustomProvider(apiIdAfter(request, "custom-providers"), key), "custom provider");
