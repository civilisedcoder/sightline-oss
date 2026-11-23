import { NextResponse } from "next/server";
import { fetchAwsAnomalies } from "@/lib/anomalies/aws";
import { fixtureAwsAnomalies, parseAnomalyRequest, runAnomalyScan } from "@/lib/anomalies/service";
import { authorizeRequest } from "@/lib/auth";
import { CostQueryError, fixtureIncidentLines, queryCosts } from "@/lib/cost-data";
import { costContext } from "@/lib/cost-data/service";
import { getScanStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/aws/anomalies: Sightline's deterministic detector over daily cost
 * (CUR or Cost Explorer) plus AWS Cost Anomaly Detection (ce:GetAnomalies).
 * Query: groupBy, tagKey, days, baselineDays, z, pct (%), minImpact, demo=1.
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
  const params = new URL(request.url).searchParams;
  try {
    const req = parseAnomalyRequest(params);
    const demo = params.get("demo") === "1";
    const ctx = await costContext(getScanStore(), demo);
    const result = await runAnomalyScan(req, {
      hasCur: Boolean(!demo && ctx.deps && "cur" in ctx.deps && ctx.deps.cur),
      query: (q) => queryCosts(q, demo ? { demo: true, fixtureLines: fixtureIncidentLines } : ctx.deps),
      awsAnomalies: demo ? async (_s, end) => fixtureAwsAnomalies(end) : (start, end) => fetchAwsAnomalies({ start, end, credentials: ctx.credentials }),
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof CostQueryError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("[sightline] anomaly scan failed:", err instanceof Error ? err.name : "error");
    return NextResponse.json({ error: "Anomaly scan failed" }, { status: 500 });
  }
}
