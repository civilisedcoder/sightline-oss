import { NextResponse } from "next/server";
import { describeFilter, FilterSyntaxError } from "@/lib/filter-lang";
import { apiJsonBody, apiKeyHandler, ApiHttpError } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/v1/filters/validate (any valid key): parse a filter expression
 * without running it. 200 with the canonical form and compiled model, or 400
 * with the error and its position (0-based offset, 1-based line/column).
 * Pure: reads nothing and calls no cloud API. The Terraform provider uses it
 * for plan-time validation.
 */
function validate(filter: string) {
  try {
    return describeFilter(filter);
  } catch (err) {
    if (err instanceof FilterSyntaxError) {
      return NextResponse.json({ valid: false, error: err.message, detail: err.detail, position: err.position, line: err.line, column: err.column }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    throw err;
  }
}

export const POST = apiKeyHandler(
  null,
  async (request) => {
    const body = (await apiJsonBody(request)) as { filter?: unknown } | null;
    if (typeof body?.filter !== "string") throw new ApiHttpError(400, "Body must be {\"filter\": \"<expression>\"}");
    return validate(body.filter);
  },
  "filter validation"
);

/** GET /api/v1/filters/validate?filter=<expression> (any valid key): same as POST. */
export const GET = apiKeyHandler(
  null,
  async (request) => {
    const filter = new URL(request.url).searchParams.get("filter");
    if (filter === null) throw new ApiHttpError(400, "Pass the expression as ?filter=");
    return validate(filter);
  },
  "filter validation"
);
