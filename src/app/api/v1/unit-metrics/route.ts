import { unitMetrics, writeUnitMetric } from "@/lib/public-api/data";
import { apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/unit-metrics (unit-metrics:read): metric definitions with a points summary. */
export const GET = apiKeyHandler("unit-metrics:read", () => unitMetrics(), "unit metrics");

/** POST /api/v1/unit-metrics (unit-metrics:write): { name, unit, source: csv|api|cloudwatch, cloudwatch?, scope? }. */
export const POST = apiKeyHandler("unit-metrics:write", async (request, key) => writeUnitMetric(await apiJsonBody(request), key), "unit metrics", 201);
