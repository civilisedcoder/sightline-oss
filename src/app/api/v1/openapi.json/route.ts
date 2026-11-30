import { NextResponse } from "next/server";
import { hasEe } from "@/lib/plugins/ee";
import { openApiDocument } from "@/lib/public-api/openapi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/v1/openapi.json: the public API description (no key needed; it holds no data).
 * Community builds (no ee/) describe only the operations they serve.
 */
export async function GET(request: Request) {
  const doc = openApiDocument(new URL(request.url).origin, { enterprise: await hasEe() });
  return NextResponse.json(doc, { headers: { "Cache-Control": "public, max-age=300" } });
}
