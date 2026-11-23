import { dashboards, writeDashboard } from "@/lib/public-api/data";
import { apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/dashboards (dashboards:read). */
export const GET = apiKeyHandler("dashboards:read", () => dashboards(), "dashboards");

/** POST /api/v1/dashboards (dashboards:write). */
export const POST = apiKeyHandler("dashboards:write", async (request, key) => writeDashboard(await apiJsonBody(request), key), "dashboards", 201);
