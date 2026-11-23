import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import { testCurConnection } from "@/lib/cost-data/service";
import { getScanStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/aws/cur/test: read-only probe of the configured CUR 2.0 table via Athena. */
export async function POST(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
  try {
    return NextResponse.json(await testCurConnection(getScanStore()), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[sightline] CUR test failed:", err instanceof Error ? err.name : "error");
    return NextResponse.json({ error: "CUR test failed" }, { status: 500 });
  }
}
