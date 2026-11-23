import { virtualTags, writeVirtualTag } from "@/lib/public-api/data";
import { apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/virtual-tags (virtual-tags:read). */
export const GET = apiKeyHandler("virtual-tags:read", () => virtualTags(), "virtual-tags");

/** POST /api/v1/virtual-tags (virtual-tags:write). */
export const POST = apiKeyHandler("virtual-tags:write", async (request, key) => writeVirtualTag(await apiJsonBody(request), key), "virtual-tags", 201);
