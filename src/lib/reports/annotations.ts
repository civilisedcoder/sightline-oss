/**
 * Report annotations: dated notes on a saved report ("migrated to Graviton",
 * "Black Friday load test") drawn on its chart and listed under it, and
 * included in scheduled sends when they fall inside the report's range.
 * Stored in their own platform document so editing a report never drops them.
 */
import { newId, VirtualTagConfigError } from "@/lib/allocation/virtual-tags";
import { readDoc, updateDoc } from "@/lib/platform/docs";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";

export const ANNOTATIONS_DOC = "report-annotations";
export const MAX_ANNOTATIONS_PER_REPORT = 100;
export const MAX_ANNOTATION_TEXT = 280;

export interface ReportAnnotation {
  id: string;
  reportId: string;
  /** YYYY-MM-DD (UTC day the note refers to). */
  date: string;
  text: string;
  createdBy: string;
  createdAt: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isCalendarDate = (s: string) => DATE_RE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export function parseAnnotation(raw: unknown, reportId: string, by: string, now = new Date()): ReportAnnotation {
  if (!raw || typeof raw !== "object") throw new VirtualTagConfigError("Body must be an object");
  const r = raw as Record<string, unknown>;
  const date = String(r.date ?? "");
  if (!isCalendarDate(date)) throw new VirtualTagConfigError("Date must be a real YYYY-MM-DD date");
  // Control characters would break chat and email formatting; collapse whitespace.
  const text = String(r.text ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) throw new VirtualTagConfigError("Note text is required");
  if (text.length > MAX_ANNOTATION_TEXT) throw new VirtualTagConfigError(`Note text: at most ${MAX_ANNOTATION_TEXT} characters`);
  return { id: newId("ann"), reportId, date, text, createdBy: by, createdAt: now.toISOString() };
}

const sortByDate = (a: ReportAnnotation, b: ReportAnnotation) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt);

export async function listAnnotations(reportId: string, store: PlatformStore = getPlatformStore()): Promise<ReportAnnotation[]> {
  return (await readDoc<ReportAnnotation[]>(ANNOTATIONS_DOC, [], store)).filter((a) => a.reportId === reportId).sort(sortByDate);
}

/** Annotations for [start, end) (end exclusive, like cost queries). */
export const annotationsInRange = (list: ReportAnnotation[], start: string, end: string) => list.filter((a) => a.date >= start && a.date < end);

export async function addAnnotation(reportId: string, raw: unknown, by: string, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<ReportAnnotation> {
  const a = parseAnnotation(raw, reportId, by, now);
  return updateDoc<ReportAnnotation[], ReportAnnotation>(
    ANNOTATIONS_DOC,
    [],
    (list) => {
      if (list.filter((x) => x.reportId === reportId).length >= MAX_ANNOTATIONS_PER_REPORT) throw new VirtualTagConfigError(`At most ${MAX_ANNOTATIONS_PER_REPORT} notes per report; delete old ones first`);
      return { doc: [...list, a], result: a };
    },
    store
  );
}

/** The removed annotation, or undefined when it doesn't exist on this report. */
export function deleteAnnotation(reportId: string, id: string, store: PlatformStore = getPlatformStore()): Promise<ReportAnnotation | undefined> {
  return updateDoc<ReportAnnotation[], ReportAnnotation | undefined>(
    ANNOTATIONS_DOC,
    [],
    (list) => {
      const hit = list.find((a) => a.id === id && a.reportId === reportId);
      return { doc: hit ? list.filter((a) => a !== hit) : list, result: hit };
    },
    store
  );
}

export const deleteReportAnnotations = (reportId: string, store: PlatformStore = getPlatformStore()) =>
  updateDoc<ReportAnnotation[], void>(ANNOTATIONS_DOC, [], (list) => ({ doc: list.filter((a) => a.reportId !== reportId), result: undefined }), store);
