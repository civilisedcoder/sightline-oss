import { removeReport, reportById, writeReport } from "@/lib/public-api/data";
import { apiIdAfter, apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/reports/<id> (reports:read). */
export const GET = apiKeyHandler("reports:read", (request) => reportById(apiIdAfter(request, "reports")), "report");

/** PUT /api/v1/reports/<id> (reports:write). */
export const PUT = apiKeyHandler("reports:write", async (request, key) => writeReport(await apiJsonBody(request), key, apiIdAfter(request, "reports")), "report");

/** DELETE /api/v1/reports/<id> (reports:write). */
export const DELETE = apiKeyHandler("reports:write", (request, key) => removeReport(apiIdAfter(request, "reports"), key), "report");
