import { removeUnitMetric, unitMetricById, writeUnitMetric } from "@/lib/public-api/data";
import { apiIdAfter, apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/unit-metrics/<id> (unit-metrics:read). */
export const GET = apiKeyHandler("unit-metrics:read", (request) => unitMetricById(apiIdAfter(request, "unit-metrics")), "unit metric");

/** PUT /api/v1/unit-metrics/<id> (unit-metrics:write): full replace of the definition; stored points are kept. */
export const PUT = apiKeyHandler("unit-metrics:write", async (request, key) => writeUnitMetric(await apiJsonBody(request), key, apiIdAfter(request, "unit-metrics")), "unit metric");

/** DELETE /api/v1/unit-metrics/<id> (unit-metrics:write): removes the metric, its points and its dashboard widgets. */
export const DELETE = apiKeyHandler("unit-metrics:write", (request, key) => removeUnitMetric(apiIdAfter(request, "unit-metrics"), key), "unit metric");
