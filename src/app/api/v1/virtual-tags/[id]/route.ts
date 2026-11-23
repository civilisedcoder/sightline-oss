import { removeVirtualTag, virtualTagById, writeVirtualTag } from "@/lib/public-api/data";
import { apiIdAfter, apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/virtual-tags/<id> (virtual-tags:read). */
export const GET = apiKeyHandler("virtual-tags:read", (request) => virtualTagById(apiIdAfter(request, "virtual-tags")), "virtual-tag");

/** PUT /api/v1/virtual-tags/<id> (virtual-tags:write). */
export const PUT = apiKeyHandler(
  "virtual-tags:write",
  async (request, key) => writeVirtualTag(await apiJsonBody(request), key, apiIdAfter(request, "virtual-tags")),
  "virtual-tag"
);

/** DELETE /api/v1/virtual-tags/<id> (virtual-tags:write). */
export const DELETE = apiKeyHandler("virtual-tags:write", (request, key) => removeVirtualTag(apiIdAfter(request, "virtual-tags"), key), "virtual-tag");
