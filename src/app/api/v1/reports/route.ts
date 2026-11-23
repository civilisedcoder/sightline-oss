import { reports, writeReport } from "@/lib/public-api/data";
import { apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/reports (reports:read). */
export const GET = apiKeyHandler("reports:read", () => reports(), "reports");

/** POST /api/v1/reports (reports:write). */
export const POST = apiKeyHandler("reports:write", async (request, key) => writeReport(await apiJsonBody(request), key), "reports", 201);
