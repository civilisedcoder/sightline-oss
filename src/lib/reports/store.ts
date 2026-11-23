import { readDoc, updateDoc } from "@/lib/platform/docs";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { VirtualTagConfigError } from "@/lib/allocation/virtual-tags";
import { listPolicies } from "@/lib/allocation/store";
import { listMetrics } from "@/lib/unit-costs/store";
import { loadNotificationConfig } from "@/lib/notify/config";
import { deleteReportAnnotations } from "./annotations";
import { parseDashboard, parseReport, type Dashboard, type SavedReport } from "./reports";

export const MAX_REPORTS = 200;

export const listReports = (store: PlatformStore = getPlatformStore()) => readDoc<SavedReport[]>("reports", [], store);
export const getReport = async (id: string, store: PlatformStore = getPlatformStore()) => (await listReports(store)).find((r) => r.id === id);

export async function saveReport(raw: unknown, by: string, id?: string, store: PlatformStore = getPlatformStore()): Promise<SavedReport> {
  const channels = new Set((await loadNotificationConfig(store)).channels.map((c) => c.id));
  return updateDoc<SavedReport[], SavedReport>(
    "reports",
    [],
    (list) => {
      const existing = id ? list.find((r) => r.id === id) : undefined;
      if (id && !existing) throw new VirtualTagConfigError("Report not found");
      if (!existing && list.length >= MAX_REPORTS) throw new VirtualTagConfigError(`At most ${MAX_REPORTS} reports`);
      const rep = parseReport(raw, by, channels, existing);
      return { doc: existing ? list.map((r) => (r.id === rep.id ? rep : r)) : [...list, rep], result: rep };
    },
    store
  );
}

export async function deleteReport(id: string, store: PlatformStore = getPlatformStore()): Promise<boolean> {
  const ok = await updateDoc<SavedReport[], boolean>("reports", [], (list) => ({ doc: list.filter((r) => r.id !== id), result: list.some((r) => r.id === id) }), store);
  // Drop the report from dashboards so they never reference a missing report.
  await updateDoc<Dashboard[], void>("dashboards", [], (list) => ({ doc: list.map((d) => ({ ...d, widgets: d.widgets.filter((w) => !(w.kind === "report" && w.reportId === id)) })), result: undefined }), store);
  if (ok) await deleteReportAnnotations(id, store);
  return ok;
}

export const listDashboards = (store: PlatformStore = getPlatformStore()) => readDoc<Dashboard[]>("dashboards", [], store);
export const getDashboard = async (id: string, store: PlatformStore = getPlatformStore()) => (await listDashboards(store)).find((d) => d.id === id);

export async function saveDashboard(raw: unknown, by: string, id?: string, store: PlatformStore = getPlatformStore()): Promise<Dashboard> {
  const known = {
    reports: new Set((await listReports(store)).map((r) => r.id)),
    metrics: new Set((await listMetrics(store)).map((m) => m.id)),
    policies: new Set((await listPolicies(store)).map((p) => p.id)),
  };
  return updateDoc<Dashboard[], Dashboard>(
    "dashboards",
    [],
    (list) => {
      const existing = id ? list.find((d) => d.id === id) : undefined;
      if (id && !existing) throw new VirtualTagConfigError("Dashboard not found");
      if (!existing && list.length >= 50) throw new VirtualTagConfigError("At most 50 dashboards");
      const d = parseDashboard(raw, by, known, existing);
      return { doc: existing ? list.map((x) => (x.id === d.id ? d : x)) : [...list, d], result: d };
    },
    store
  );
}

export const deleteDashboard = (id: string, store: PlatformStore = getPlatformStore()) =>
  updateDoc<Dashboard[], boolean>("dashboards", [], (list) => ({ doc: list.filter((d) => d.id !== id), result: list.some((d) => d.id === id) }), store);
