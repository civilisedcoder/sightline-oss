import { readDoc, updateDoc } from "@/lib/platform/docs";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { listVirtualTags } from "@/lib/allocation/store";
import { VirtualTagConfigError } from "@/lib/allocation/virtual-tags";
import type { Dashboard } from "@/lib/reports/reports";
import { loadEe } from "@/lib/plugins/ee";
import { mergePoints, parseUnitMetric, UNIT_METRICS_KEY as KEY, type Points, type UnitMetric } from "./unit-costs";

const pointsKey = (id: string) => `unit-points-${id}`;
export const MAX_METRICS = 50;

/** 404-flavoured config error (routes map httpStatus 404 to Not Found). */
class MetricNotFoundError extends VirtualTagConfigError {
  readonly httpStatus = 404;
}

export const listMetrics = (store: PlatformStore = getPlatformStore()) => readDoc<UnitMetric[]>(KEY, [], store);
export const getMetric = async (id: string, store: PlatformStore = getPlatformStore()) => (await listMetrics(store)).find((m) => m.id === id);

export async function saveMetric(raw: unknown, by: string, id?: string, store: PlatformStore = getPlatformStore()): Promise<UnitMetric> {
  const vtagIds = new Set((await listVirtualTags(store)).map((v) => v.id));
  const ee = await loadEe();
  const conns = new Map((ee ? await ee.metricImports.listConnections(store) : []).map((c) => [c.id, c.kind]));
  return updateDoc<UnitMetric[], UnitMetric>(
    KEY,
    [],
    (list) => {
      const existing = id ? list.find((m) => m.id === id) : undefined;
      if (id && !existing) throw new MetricNotFoundError("Unit metric not found");
      if (!existing && list.length >= MAX_METRICS) throw new VirtualTagConfigError(`At most ${MAX_METRICS} unit metrics`);
      const m = parseUnitMetric(raw, by, existing);
      // A dangling virtual tag would make every unit-cost query for this metric fail later.
      if (m.scope.vtagId && !vtagIds.has(m.scope.vtagId)) throw new VirtualTagConfigError("Virtual tag not found for the cost scope");
      // Same for an import connection: it must exist and be the right kind.
      for (const kind of ["datadog", "metronome"] as const) {
        const ref = m[kind];
        if (ref && conns.get(ref.connectionId) !== kind) throw new VirtualTagConfigError(`${kind === "datadog" ? "Datadog" : "Metronome"} business metric connection ${ref.connectionId} not found`);
      }
      return { doc: existing ? list.map((x) => (x.id === m.id ? m : x)) : [...list, m], result: m };
    },
    store
  );
}

export async function deleteMetric(id: string, store: PlatformStore = getPlatformStore()): Promise<boolean> {
  const ok = await updateDoc<UnitMetric[], boolean>(KEY, [], (list) => ({ doc: list.filter((m) => m.id !== id), result: list.some((m) => m.id === id) }), store);
  if (ok) {
    await store.putConfig(pointsKey(id), {});
    // Drop the metric from dashboards so they never reference a missing metric (same as deleteReport).
    await updateDoc<Dashboard[], void>("dashboards", [], (list) => ({ doc: list.map((d) => ({ ...d, widgets: d.widgets.filter((w) => !(w.kind === "unit-cost" && w.metricId === id)) })), result: undefined }), store);
  }
  return ok;
}

export const getPoints = (id: string, store: PlatformStore = getPlatformStore()) => readDoc<Points>(pointsKey(id), {}, store);

export function putPoints(id: string, incoming: Points, mode: "merge" | "replace", store: PlatformStore = getPlatformStore()): Promise<number> {
  return updateDoc<Points, number>(pointsKey(id), {}, (cur) => {
    const doc = mergePoints(cur, incoming, mode);
    return { doc, result: Object.keys(doc).length };
  }, store);
}
