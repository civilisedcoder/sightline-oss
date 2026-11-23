import { clearUnitMetricPoints, MAX_POINTS_BODY, putUnitMetricPoints, unitMetricPoints } from "@/lib/public-api/data";
import { apiIdAfter, apiKeyHandler, ApiHttpError } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/unit-metrics/<id>/points (unit-metrics:read): stored daily values, oldest first. */
export const GET = apiKeyHandler("unit-metrics:read", (request) => unitMetricPoints(apiIdAfter(request, "unit-metrics")), "unit metric points");

/**
 * POST /api/v1/unit-metrics/<id>/points[?mode=merge|replace] (unit-metrics:write).
 * Body: application/json { points: [{ date, value }] } or text/csv "date,value" lines (1 MB max).
 * CloudWatch sync is not offered to API keys (it calls AWS); use the session UI.
 */
export const POST = apiKeyHandler(
  "unit-metrics:write",
  async (request, key) => {
    const id = apiIdAfter(request, "unit-metrics");
    const mode = new URL(request.url).searchParams.get("mode") ?? "merge";
    const type = request.headers.get("content-type") ?? "";
    const json = /^application\/json\b/i.test(type);
    if (!json && !/^(text\/csv|text\/plain)\b/i.test(type)) throw new ApiHttpError(415, "Send application/json { points: [{ date, value }] } or text/csv");
    if (Number(request.headers.get("content-length") ?? 0) > MAX_POINTS_BODY) throw new ApiHttpError(413, "Upload is too large (1 MB max)");
    const text = await request.text();
    if (Buffer.byteLength(text, "utf8") > MAX_POINTS_BODY) throw new ApiHttpError(413, "Upload is too large (1 MB max)");
    if (!json) return putUnitMetricPoints(id, { csv: text }, mode, key);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new ApiHttpError(400, "Body must be JSON");
    }
    return putUnitMetricPoints(id, { json: body }, mode, key);
  },
  "unit metric points"
);

/** DELETE /api/v1/unit-metrics/<id>/points (unit-metrics:write): clear every stored value. */
export const DELETE = apiKeyHandler("unit-metrics:write", (request, key) => clearUnitMetricPoints(apiIdAfter(request, "unit-metrics"), key), "unit metric points");
