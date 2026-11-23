import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import { evaluateScenario, parseScenarioBody } from "@/lib/ai-spend/api";
import { getScanStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/ai-spend/scenarios — deterministic what-if on the latest stored
 * AI spend (model-swap | routing | prompt-caching | batch | forecast).
 */
export async function POST(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
  const body = await request.json().catch(() => null);
  const parsed = parseScenarioBody(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const latest = await getScanStore().getLatestScan({ module: "llm" }).catch(() => undefined);
  if (!latest?.aiSpend) {
    return NextResponse.json({ error: "No AI spend data yet. Run a scan first." }, { status: 404 });
  }
  return NextResponse.json(evaluateScenario(latest.aiSpend, parsed));
}
