import { overlayScan } from "@/lib/plugins/hooks";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import { getScanStore, type ScopeFilter } from "@/lib/store";
import { requestScopeKey, runningScan } from "@/lib/store/scan-lock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/scan/latest — the latest stored scan (no AWS calls; auth required).
 * Optional query: scope=account|organization, connectionId=<id>.
 * Returns { result: ScanResult | null, running: { runId, startedAt } | null,
 * store: "file" | "memory" | "postgres" }.
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });

  const { searchParams } = new URL(request.url);
  const scopeRaw = searchParams.get("scope");
  if (scopeRaw && scopeRaw !== "account" && scopeRaw !== "organization") {
    return NextResponse.json({ error: "scope must be account or organization" }, { status: 400 });
  }
  const connectionId = searchParams.get("connectionId")?.trim() || undefined;
  const moduleRaw = searchParams.get("module");
  if (moduleRaw && moduleRaw !== "aws" && moduleRaw !== "llm") {
    return NextResponse.json({ error: "module must be aws or llm" }, { status: 400 });
  }
  const scanModule = (moduleRaw || undefined) as "aws" | "llm" | undefined;
  if (connectionId && connectionId.length > 200) {
    return NextResponse.json({ error: "Invalid connectionId" }, { status: 400 });
  }
  const filter: ScopeFilter = {
    ...(scopeRaw ? { scope: scopeRaw as ScopeFilter["scope"] } : {}),
    ...(scanModule ? { module: scanModule } : {}),
    ...(connectionId ? { connectionId } : {}),
  };
  const store = getScanStore();
  try {
    const result = (await overlayScan(await store.getLatestScan(filter))) ?? null;
    const running =
      runningScan(requestScopeKey({ scope: scopeRaw ?? undefined, connectionId, module: scanModule })) ?? null;
    return NextResponse.json({ result, running, store: store.kind });
  } catch (err) {
    console.error("[sightline] latest scan read failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Could not read stored scans" }, { status: 500 });
  }
}
