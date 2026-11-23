import { dashboardById, removeDashboard, writeDashboard } from "@/lib/public-api/data";
import { apiIdAfter, apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/dashboards/<id> (dashboards:read). */
export const GET = apiKeyHandler("dashboards:read", (request) => dashboardById(apiIdAfter(request, "dashboards")), "dashboard");

/** PUT /api/v1/dashboards/<id> (dashboards:write). */
export const PUT = apiKeyHandler("dashboards:write", async (request, key) => writeDashboard(await apiJsonBody(request), key, apiIdAfter(request, "dashboards")), "dashboard");

/** DELETE /api/v1/dashboards/<id> (dashboards:write). */
export const DELETE = apiKeyHandler("dashboards:write", (request, key) => removeDashboard(apiIdAfter(request, "dashboards"), key), "dashboard");
