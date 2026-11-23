import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import { CostQueryError, costResultToCsv, parseCostQuery, queryCosts } from "@/lib/cost-data";
import { awsCostCredentials, effectiveCurConfig } from "@/lib/cost-data/service";
import type { AwsSetupState } from "@/lib/setup/state";
import { getScanStore } from "@/lib/store";
import { resolveQueryVtag } from "@/lib/allocation/store";
import { customCostSource } from "@/lib/custom-providers/source";
import { aiCostSource } from "@/lib/plugins/hooks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/aws/costs: daily cost grouped by service|account|region|usage_type|resource_id|tag|vtag
 * (optionally a second dimension, groupBy2). Query: start, end (YYYY-MM-DD, end exclusive),
 * groupBy (also "provider": AWS, an imported custom provider or an AI vendor; and the AI spend
 * dimensions ai_model|ai_developer|ai_team|ai_app|ai_source), groupBy2, tagKey, vtag (virtual tag id), metric (unblended|net_unblended|amortized|net_amortized),
 * filter.<dimension>=a,b, limit, format=json|csv, demo=1 (fixture CUR rows).
 * Source: CUR 2.0 via Athena when configured, else Cost Explorer, plus imported custom providers and
 * reconciled AI spend (LLM usage; Bedrock comes from the AWS bill only). Read-only.
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
  const params = new URL(request.url).searchParams;
  const format = params.get("format") ?? "json";
  if (format !== "json" && format !== "csv") return NextResponse.json({ error: "format must be json or csv" }, { status: 400 });
  try {
    const q = await resolveQueryVtag(parseCostQuery(params));
    const demo = params.get("demo") === "1";
    const state = demo ? undefined : ((await getScanStore().getSetupState("aws")) as AwsSetupState | undefined);
    const result = await queryCosts(q, {
      demo,
      cur: demo ? undefined : effectiveCurConfig(state),
      credentials: demo ? undefined : await awsCostCredentials(state),
      custom: demo ? undefined : customCostSource(),
      ai: aiCostSource({ demo }),
    });
    if (format === "csv") {
      return new NextResponse(costResultToCsv(result), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="sightline-costs-${q.groupBy}-${q.start}-${q.end}.csv"`,
          "Cache-Control": "no-store",
        },
      });
    }
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof CostQueryError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error("[sightline] cost query failed:", err instanceof Error ? err.name : "error");
    return NextResponse.json({ error: "Cost query failed" }, { status: 500 });
  }
}
