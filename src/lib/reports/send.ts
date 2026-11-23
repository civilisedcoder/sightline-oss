/**
 * Scheduled report delivery through the notification channels (Slack,
 * Teams, email, webhook). Runs from the daily scheduler job; each report is
 * sent at most once per period (dedupe key report:<id>:<period>).
 *
 * Email channels get the same report PDF as "Download PDF" (generated once
 * per send). Slack/Teams/webhooks stay text + link; incoming webhooks cannot
 * attach files. If PDF generation fails or the file is too large, the text
 * email still goes out.
 */
import { resolveQueryVtag } from "@/lib/allocation/store";
import type { QueryRunner } from "@/lib/allocation/service";
import type { CostQueryResult } from "@/lib/cost-data/types";
import { loadNotificationConfig } from "@/lib/notify/config";
import { dispatch, type DispatchSummary } from "@/lib/notify/dispatch";
import type { SendDeps } from "@/lib/notify/send";
import type { NotifyEvent } from "@/lib/notify/types";
import { audit } from "@/lib/platform/audit";
import type { PlatformStore } from "@/lib/platform/store";
import { dueToday, rangeLabel, reportQuery, type SavedReport } from "./reports";
import { listReports } from "./store";
import { annotationsInRange, listAnnotations, type ReportAnnotation } from "./annotations";
import { reportForecast, type ReportForecast } from "./forecast";
import { buildScheduledReportPdf, type PdfAttachResult } from "./pdf-attach";

const money = (n: number, c: string) => `${c === "USD" ? "$" : `${c} `}${n.toFixed(2)}`;

export interface ReportExtras {
  forecast?: ReportForecast;
  annotations?: ReportAnnotation[];
}

// Slack shows 15 lines: up to 10 groups, 4 notes and an "earlier notes" line.
const MAX_NOTE_LINES = 4;

export function reportEvent(rep: SavedReport, r: CostQueryResult, base: string, key: string, channelIds: string[], extras: ReportExtras = {}): NotifyEvent {
  const top = r.groups.slice(0, 10);
  const f = extras.forecast;
  const aiText = r.aiSpend?.providers.length ? ` Includes AI spend ${money(r.aiSpend.total, r.currency)} (${r.aiSpend.providers.join(", ")}).` : "";
  const forecastText = f?.available ? ` Month-end forecast ${money(f.monthEnd, f.currency)} (80% range ${money(f.low, f.currency)} to ${money(f.high, f.currency)}).` : "";
  const notes = annotationsInRange(extras.annotations ?? [], r.query.start, r.query.end);
  const noteLines = notes.slice(-MAX_NOTE_LINES).map((a) => `Note ${a.date}: ${a.text}`);
  if (notes.length > MAX_NOTE_LINES) noteLines.unshift(`${notes.length - MAX_NOTE_LINES} earlier note(s) in range; open the report to see all.`);
  return {
    type: "report.scheduled",
    key,
    title: `Report: ${rep.name} (${rangeLabel(rep.range)})`,
    summary: `${money(r.total, r.currency)} total, ${r.query.start} to ${r.query.end} (end exclusive), ${r.query.metric.replace("_", " ")} cost.${aiText}${forecastText}`,
    lines: [...top.map((g) => `${g.group}: ${money(g.total, r.currency)} (${r.total ? ((g.total / r.total) * 100).toFixed(1) : "0.0"}%)`), ...noteLines],
    severity: "info",
    currency: r.currency,
    link: `${base}/aws/reports?id=${encodeURIComponent(rep.id)}`,
    channelIds,
  };
}

export async function runReport(rep: SavedReport, run: QueryRunner, store: PlatformStore, now: Date) {
  return run(await resolveQueryVtag(reportQuery(rep, now), store));
}

/** Attach the Download-PDF equivalent when the schedule wants it (default on). */
export type PdfBuilder = (rep: SavedReport, opts: { run: QueryRunner; store: PlatformStore; now: Date }) => Promise<PdfAttachResult>;

async function withScheduledPdf(
  event: NotifyEvent,
  rep: SavedReport,
  opts: { run: QueryRunner; store: PlatformStore; now: Date; actor?: { sub: string; via?: string }; buildPdf?: PdfBuilder }
): Promise<NotifyEvent> {
  if (rep.schedule?.attachPdf === false) return event;
  const pdf = await (opts.buildPdf ?? buildScheduledReportPdf)(rep, opts);
  if (pdf.ok) {
    await audit(
      {
        action: "export.pdf",
        actor: opts.actor ?? { sub: "scheduler", via: "cron" },
        target: rep.name,
        details: { kind: "report", id: rep.id, via: "scheduled", bytes: pdf.attachment.content.length },
      },
      opts.store,
      opts.now
    );
    return { ...event, attachments: [pdf.attachment] };
  }
  if (pdf.reason === "too-large") {
    return {
      ...event,
      lines: [...event.lines, "PDF was too large to attach; open the report link to download it."],
    };
  }
  // Generation failed: still send the text email (no attachment, no extra line).
  return event;
}

export async function sendReport(rep: SavedReport, opts: { run: QueryRunner; store: PlatformStore; send: SendDeps; now: Date; base: string; key: string; actor?: { sub: string; via?: string }; buildPdf?: PdfBuilder }): Promise<DispatchSummary> {
  if (!rep.schedule?.channelIds.length) return { sent: 0, failed: 0, deduped: 0, rateLimited: 0, unrouted: 1 };
  const r = await runReport(rep, opts.run, opts.store, opts.now);
  const [forecast, annotations] = await Promise.all([reportForecast(rep, opts.run, opts.store, opts.now), listAnnotations(rep.id, opts.store)]);
  const cfg = await loadNotificationConfig(opts.store);
  const event = await withScheduledPdf(reportEvent(rep, r, opts.base, opts.key, rep.schedule.channelIds, { forecast, annotations }), rep, opts);
  return dispatch([event], cfg, { ...opts.send, store: opts.store, now: opts.now, actor: opts.actor });
}

/** Send every report due today. Failures of one report don't stop the others. */
export async function runScheduledReports(opts: { run: QueryRunner; store: PlatformStore; send: SendDeps; now: Date; base: string }) {
  const total: DispatchSummary & { reports: number; errors: number } = { sent: 0, failed: 0, deduped: 0, rateLimited: 0, unrouted: 0, reports: 0, errors: 0 };
  for (const rep of await listReports(opts.store)) {
    const period = rep.schedule ? dueToday(rep.schedule, opts.now) : null;
    if (!period) continue;
    total.reports++;
    try {
      const s = await sendReport(rep, { ...opts, key: `report:${rep.id}:${period}` });
      for (const k of ["sent", "failed", "deduped", "rateLimited", "unrouted"] as const) total[k] += s[k];
    } catch (err) {
      total.errors++;
      console.error("[sightline] scheduled report failed:", err instanceof Error ? err.name : "error");
    }
  }
  return total;
}
