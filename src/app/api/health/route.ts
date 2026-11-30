import { NextResponse } from "next/server";
import pkg from "../../../../package.json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/health: liveness probe for containers and load balancers.
 * Public and data-free: it reports only that the process serves requests and
 * the app version. It never touches the database, AWS or any stored secret.
 */
export async function GET() {
  return NextResponse.json({ status: "ok", version: pkg.version }, { headers: { "Cache-Control": "no-store" } });
}
