import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import { getScanRun, listScanRuns } from "@/lib/scan-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/scan/runs — recent ScanRun records (auth required).
 * Optional query: id=<runId> for one run, limit=<n> (default 20, max 50).
 * Run metadata only (status, regions, per-region errors, counts) — no findings.
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) {
    return NextResponse.json(auth.body, { status: auth.status });
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  if (id) {
    const run = await getScanRun(id);
    return run
      ? NextResponse.json(run)
      : NextResponse.json({ error: "Scan run not found" }, { status: 404 });
  }
  const limitRaw = Number.parseInt(searchParams.get("limit") ?? "20", 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 50) : 20;
  return NextResponse.json({ runs: await listScanRuns(limit) });
}
