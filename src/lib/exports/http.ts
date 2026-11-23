import { pdfFilename, snapshotToPdf } from "./render-pdf";
import type { Snapshot } from "./snapshot";

/** PDF download response for a snapshot. */
export function pdfResponse(snap: Snapshot, extraHeaders: Record<string, string> = {}): Response {
  const body = snapshotToPdf(snap);
  return new Response(new Uint8Array(body), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${pdfFilename(snap.title, snap.generatedAt)}"`,
      "Content-Length": String(body.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}
