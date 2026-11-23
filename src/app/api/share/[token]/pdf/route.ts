import { pdfResponse } from "@/lib/exports/http";
import { resolveShare } from "@/lib/exports/shares";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NOT_FOUND = { error: "This link has expired, was revoked, or does not exist." };

/**
 * GET /api/share/<token>/pdf (public): the shared snapshot as a PDF. The
 * token is the only credential; nothing beyond the snapshot is reachable.
 */
export async function GET(request: Request) {
  const parts = new URL(request.url).pathname.split("/");
  const token = decodeURIComponent(parts[parts.indexOf("share") + 1] ?? "");
  try {
    const hit = await resolveShare(token);
    if (!hit) return Response.json(NOT_FOUND, { status: 404, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
    return pdfResponse(hit.snapshot, { "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" });
  } catch (err) {
    console.error("[sightline] shared PDF failed:", err instanceof Error ? err.name : "error");
    return Response.json({ error: "Shared PDF failed" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
