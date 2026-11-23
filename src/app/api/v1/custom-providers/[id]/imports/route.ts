import { MAX_UPLOAD_BYTES } from "@/lib/custom-providers/focus";
import { clearCustomProviderMonth, customProviderImports, importCustomProviderCsv } from "@/lib/public-api/data";
import { apiIdAfter, apiKeyHandler, ApiHttpError } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/custom-providers/<id>/imports (custom-providers:read): last 50 imports, newest first. */
export const GET = apiKeyHandler("custom-providers:read", (request) => customProviderImports(apiIdAfter(request, "custom-providers")), "custom provider imports");

/**
 * POST /api/v1/custom-providers/<id>/imports[?dryRun=1][&spread=0] (custom-providers:write).
 * Body: the FOCUS 1.x CSV as text/csv. Any error stores nothing (422 with line numbers).
 */
export const POST = apiKeyHandler(
  "custom-providers:write",
  async (request, key) => {
    const id = apiIdAfter(request, "custom-providers");
    const params = new URL(request.url).searchParams;
    const type = request.headers.get("content-type") ?? "";
    if (type && !/^(text\/csv|text\/plain|application\/octet-stream|application\/vnd\.ms-excel)\b/.test(type)) throw new ApiHttpError(415, "Upload the CSV as text/csv");
    if (Number(request.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES) throw new ApiHttpError(413, `Upload is too large (${MAX_UPLOAD_BYTES / 1_000_000} MB max)`);
    return importCustomProviderCsv(id, await request.text(), { dryRun: params.get("dryRun") === "1", spread: params.get("spread") !== "0" }, key);
  },
  "custom provider import"
);

/** DELETE /api/v1/custom-providers/<id>/imports?month=YYYY-MM (custom-providers:write): clear one month of imported data. */
export const DELETE = apiKeyHandler(
  "custom-providers:write",
  (request, key) => clearCustomProviderMonth(apiIdAfter(request, "custom-providers"), new URL(request.url).searchParams.get("month") ?? "", key),
  "custom provider import"
);
