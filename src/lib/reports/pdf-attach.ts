/**
 * Build a report PDF for scheduled / "Send now" email attachments.
 * Reuses the same snapshot + renderer as Download PDF so figures match.
 * Failures and oversize PDFs are soft: the text email still goes out.
 */
import { snapshotToPdf } from "@/lib/exports/render-pdf";
import { reportSnapshot } from "@/lib/exports/snapshot";
import type { QueryRunner } from "@/lib/allocation/service";
import type { PlatformStore } from "@/lib/platform/store";
import type { SavedReport } from "./reports";

/** Soft cap so SMTP/SES stay reliable; oversized PDFs are skipped. */
export const MAX_SCHEDULED_PDF_BYTES = 8 * 1024 * 1024;

export interface MailAttachment {
  filename: string;
  contentType: "application/pdf";
  content: Buffer;
}

/** ASCII-only download name: Sightline-<slug>-report.pdf (or Sightline-report.pdf), length-capped. */
export function scheduledPdfFilename(reportName: string): string {
  const slug = reportName
    .normalize("NFKD")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "")
    .toLowerCase();
  return slug ? `Sightline-${slug}-report.pdf` : "Sightline-report.pdf";
}

export type PdfAttachResult =
  | { ok: true; attachment: MailAttachment }
  | { ok: false; reason: "too-large"; bytes: number }
  | { ok: false; reason: "error" };

/**
 * Snapshot + render once. Never throws: callers keep sending the text body
 * when this returns `{ ok: false }`.
 */
export async function buildScheduledReportPdf(
  rep: SavedReport,
  opts: { run: QueryRunner; store: PlatformStore; now: Date }
): Promise<PdfAttachResult> {
  try {
    const snap = await reportSnapshot(rep, opts.run, opts.store, opts.now, { notes: true });
    const content = snapshotToPdf(snap);
    if (content.length > MAX_SCHEDULED_PDF_BYTES) return { ok: false, reason: "too-large", bytes: content.length };
    return { ok: true, attachment: { filename: scheduledPdfFilename(rep.name), contentType: "application/pdf", content } };
  } catch (err) {
    console.error("[sightline] scheduled report PDF failed:", err instanceof Error ? err.name : "error");
    return { ok: false, reason: "error" };
  }
}
