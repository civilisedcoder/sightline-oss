/**
 * Persistence for virtual tags and allocation policies (platform store
 * documents "virtual-tags" and "allocations").
 */
import { readDoc, updateDoc } from "@/lib/platform/docs";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { CostQueryError, type CostQuery } from "@/lib/cost-data/types";
import { parseVirtualTag, VirtualTagConfigError, type VirtualTag } from "./virtual-tags";
import { parseAllocationPolicy, type AllocationPolicy } from "./showback";
import { UNIT_METRICS_KEY, type UnitMetric } from "@/lib/unit-costs/unit-costs";

const VT_KEY = "virtual-tags";
const AL_KEY = "allocations";
export const MAX_VIRTUAL_TAGS = 50;
export const MAX_POLICIES = 50;

export async function listVirtualTags(store: PlatformStore = getPlatformStore()): Promise<VirtualTag[]> {
  return readDoc<VirtualTag[]>(VT_KEY, [], store);
}

export async function getVirtualTag(id: string, store: PlatformStore = getPlatformStore()): Promise<VirtualTag | undefined> {
  return (await listVirtualTags(store)).find((v) => v.id === id);
}

export function saveVirtualTag(raw: unknown, by: string, id?: string, store: PlatformStore = getPlatformStore()): Promise<VirtualTag> {
  return updateDoc<VirtualTag[], VirtualTag>(
    VT_KEY,
    [],
    (list) => {
      const existing = id ? list.find((v) => v.id === id) : undefined;
      if (id && !existing) throw new VirtualTagConfigError("Virtual tag not found");
      const vt = parseVirtualTag(raw, by, existing);
      if (list.some((v) => v.id !== vt.id && v.key.toLowerCase() === vt.key.toLowerCase())) throw new VirtualTagConfigError(`A virtual tag named "${vt.key}" already exists`);
      if (!existing && list.length >= MAX_VIRTUAL_TAGS) throw new VirtualTagConfigError(`At most ${MAX_VIRTUAL_TAGS} virtual tags`);
      return { doc: existing ? list.map((v) => (v.id === vt.id ? vt : v)) : [...list, vt], result: vt };
    },
    store
  );
}

export async function deleteVirtualTag(id: string, store: PlatformStore = getPlatformStore()): Promise<boolean> {
  const used = (await listPolicies(store)).filter((p) => p.vtagId === id);
  if (used.length) throw new VirtualTagConfigError(`Used by allocation policy "${used[0]!.name}"; delete or change it first`);
  const metric = (await readDoc<UnitMetric[]>(UNIT_METRICS_KEY, [], store)).find((m) => m.scope.vtagId === id);
  if (metric) throw new VirtualTagConfigError(`Used by unit metric "${metric.name}" (cost scope); change it first`);
  return updateDoc<VirtualTag[], boolean>(VT_KEY, [], (list) => ({ doc: list.filter((v) => v.id !== id), result: list.some((v) => v.id === id) }), store);
}

/** Attach the virtual tag a query references (server side only). */
export async function resolveQueryVtag(q: CostQuery, store: PlatformStore = getPlatformStore()): Promise<CostQuery> {
  if (!q.vtagId) return { ...q, vtag: undefined };
  const vt = await getVirtualTag(q.vtagId, store);
  if (!vt) throw new CostQueryError("Virtual tag not found", 404);
  return { ...q, vtag: vt };
}

export async function listPolicies(store: PlatformStore = getPlatformStore()): Promise<AllocationPolicy[]> {
  return readDoc<AllocationPolicy[]>(AL_KEY, [], store);
}

export async function getPolicy(id: string, store: PlatformStore = getPlatformStore()) {
  return (await listPolicies(store)).find((p) => p.id === id);
}

export async function savePolicy(raw: unknown, by: string, id?: string, store: PlatformStore = getPlatformStore()): Promise<AllocationPolicy> {
  const vtags = await listVirtualTags(store);
  return updateDoc<AllocationPolicy[], AllocationPolicy>(
    AL_KEY,
    [],
    (list) => {
      const existing = id ? list.find((p) => p.id === id) : undefined;
      if (id && !existing) throw new VirtualTagConfigError("Allocation policy not found");
      const p = parseAllocationPolicy(raw, by, vtags, existing);
      if (!existing && list.length >= MAX_POLICIES) throw new VirtualTagConfigError(`At most ${MAX_POLICIES} policies`);
      return { doc: existing ? list.map((x) => (x.id === p.id ? p : x)) : [...list, p], result: p };
    },
    store
  );
}

export function deletePolicy(id: string, store: PlatformStore = getPlatformStore()): Promise<boolean> {
  return updateDoc<AllocationPolicy[], boolean>(AL_KEY, [], (list) => ({ doc: list.filter((p) => p.id !== id), result: list.some((p) => p.id === id) }), store);
}
