import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import { aiSpendView } from "@/lib/ai-spend/api";
import { getScanStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/ai-spend — AI spend from the latest stored scan (no AWS calls).
 * POST /api/scan ("Run scan") computes it.
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
  try {
    const latest = await getScanStore().getLatestScan({ module: "llm" });
    return NextResponse.json(
      aiSpendView(latest?.aiSpend, latest ? { scannedAt: latest.scannedAt, runId: latest.scanRun.id, mode: latest.mode } : {})
    );
  } catch (err) {
    console.error("[sightline] ai-spend read failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Could not read stored scans" }, { status: 500 });
  }
}
