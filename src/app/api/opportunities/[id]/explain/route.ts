import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import {
  LlmError,
  createLlmProvider,
  explainOpportunity,
  getRememberedOpportunity,
  isCostOpportunityLike,
  resolveLlmConfig,
} from "@/lib/llm";
import type { CostOpportunity } from "@/lib/scan-engine";
import { getScanStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUS_FOR: Record<string, number> = {
  disabled: 409,
  config: 409,
  auth: 502,
  rate_limit: 503,
  timeout: 504,
  bad_request: 502,
  not_found: 502,
  server: 502,
  network: 502,
  invalid_response: 502,
};

/**
 * POST /api/opportunities/:id/explain — plain-English explanation of one
 * CostOpportunity from the configured LLM (auth required).
 * Body (optional): { force?: boolean, opportunity?: CostOpportunity }.
 * Uses the server's copy from the latest stored scan when available; otherwise the
 * validated `opportunity` in the body (its id must match :id).
 * Returns 409 when the AI layer is disabled (SIGHTLINE_LLM_PROVIDER=none).
 * Figures in the response are always the deterministic ones; any currency
 * figure the model invents is stripped and reported in `figureCheck`.
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });

  const { id: rawId } = await ctx.params;
  let id = rawId ?? "";
  try {
    id = decodeURIComponent(id);
  } catch {
    // Already decoded / not percent-encoded.
  }
  if (!id || id.length > 300) {
    return NextResponse.json({ error: "Invalid opportunity id" }, { status: 400 });
  }

  let body: { force?: boolean; opportunity?: unknown } = {};
  if ((request.headers.get("content-type") ?? "").includes("application/json")) {
    try {
      body = ((await request.json()) ?? {}) as typeof body;
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
  }

  let opportunity: CostOpportunity | undefined = getRememberedOpportunity(id);
  if (!opportunity) {
    // Survives restarts: server-computed figures from the stored scans.
    opportunity = await getScanStore()
      .findOpportunity(id)
      .catch(() => undefined);
  }
  let source: "scan" | "request" = "scan";
  if (!opportunity && body.opportunity !== undefined) {
    if (!isCostOpportunityLike(body.opportunity) || body.opportunity.id !== id) {
      return NextResponse.json(
        { error: "Invalid opportunity", detail: "Body opportunity must be a CostOpportunity whose id matches the URL." },
        { status: 400 }
      );
    }
    opportunity = body.opportunity;
    source = "request";
  }
  if (!opportunity) {
    return NextResponse.json(
      { error: "Opportunity not found", detail: "Run a scan first, or include the opportunity in the request body." },
      { status: 404 }
    );
  }

  try {
    const provider = createLlmProvider(await resolveLlmConfig());
    const result = await explainOpportunity(opportunity, { provider, force: body.force === true });
    return NextResponse.json({ ...result, opportunitySource: source });
  } catch (err) {
    if (err instanceof LlmError) {
      return NextResponse.json(
        { error: err.code === "disabled" ? "AI layer disabled" : "Explanation failed", code: err.code, detail: err.message },
        { status: STATUS_FOR[err.code] ?? 502 }
      );
    }
    return NextResponse.json({ error: "Explanation failed", code: "internal" }, { status: 500 });
  }
}
