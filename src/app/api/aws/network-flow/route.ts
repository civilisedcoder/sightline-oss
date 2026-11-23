import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import { costContext } from "@/lib/cost-data/service";
import { getNetworkFlowReport, NetworkFlowNotConfigured } from "@/lib/network-flow/service";
import { networkFlowConfigFromEnv } from "@/lib/network-flow/config";
import { getScanStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/aws/network-flow?days=1..31[&demo=1][&refresh=1]
 * Data-transfer spend (CUR 2.0 or Cost Explorer) attributed to VPCs, subnets,
 * ENIs and resources from the customer's VPC Flow Logs (Athena, CloudWatch
 * Logs Insights or S3), per direction, with top talkers and CostOpportunity
 * items. Read-only; cached for 6 hours unless refresh=1.
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
  const p = new URL(request.url).searchParams;
  const days = Number(p.get("days") ?? 14);
  if (!Number.isInteger(days) || days < 1 || days > 31) return NextResponse.json({ error: "days must be 1 to 31" }, { status: 400 });
  try {
    if (p.get("demo") === "1") return NextResponse.json(await getNetworkFlowReport({ demo: true, regions: [] }), { headers: { "Cache-Control": "no-store" } });
    const ctx = await costContext(getScanStore(), false);
    const config = ctx.state?.networkFlow ?? networkFlowConfigFromEnv();
    if (!config) return NextResponse.json({ error: new NetworkFlowNotConfigured().message, notConfigured: true }, { status: 409 });
    const report = await getNetworkFlowReport({
      config,
      cur: ctx.deps.cur,
      credentials: ctx.credentials,
      regions: ctx.state?.regions?.length ? ctx.state.regions : [config.region],
      accountId: ctx.state?.accountId,
      days,
      refresh: p.get("refresh") === "1",
    });
    return NextResponse.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[sightline] network flow failed:", err instanceof Error ? err.name : "error");
    return NextResponse.json({ error: `Network flow cost is unavailable: ${msg.slice(0, 300)}` }, { status: 502 });
  }
}
