import { customProviders, writeCustomProvider } from "@/lib/public-api/data";
import { apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/custom-providers (custom-providers:read): providers with per-month import totals. */
export const GET = apiKeyHandler("custom-providers:read", () => customProviders(), "custom providers");

/** POST /api/v1/custom-providers (custom-providers:write): { name, currency, description? }. */
export const POST = apiKeyHandler("custom-providers:write", async (request, key) => writeCustomProvider(await apiJsonBody(request), key), "custom providers", 201);
