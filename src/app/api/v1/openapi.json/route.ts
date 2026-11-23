import { NextResponse } from "next/server";
import { openApiDocument } from "@/lib/public-api/openapi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/openapi.json: the public API description (no key needed; it holds no data). */
export async function GET(request: Request) {
  return NextResponse.json(openApiDocument(new URL(request.url).origin), { headers: { "Cache-Control": "public, max-age=300" } });
}
