import { NextResponse } from "next/server";
import { apiKeyAuth } from "@/lib/public-api/handler";
import { handleMcp } from "@/lib/public-api/mcp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/mcp: MCP (Streamable HTTP, JSON responses) over the public API (read + scoped writes).
 * Authenticate with Authorization: Bearer <slk_ key>; tools follow its scopes.
 */
export async function POST(request: Request) {
  // DNS-rebinding guard from the MCP spec: browsers send Origin; it must be this host.
  const origin = request.headers.get("origin");
  if (origin) {
    let same = false;
    try {
      same = new URL(origin).host === (request.headers.get("host") ?? new URL(request.url).host);
    } catch {
      same = false;
    }
    if (!same) return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
  }
  const a = await apiKeyAuth(request, null);
  if (!a.ok) return a.res;
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > 64 * 1024) return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }, { status: 413 });
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  if (Array.isArray(body)) return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batches are not supported" } }, { status: 400 });
  const out = await handleMcp(body, a.key);
  if (!out) return new Response(null, { status: 202 });
  return NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
}
