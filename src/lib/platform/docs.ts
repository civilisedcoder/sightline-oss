/**
 * Read-modify-write helpers for platform config documents, serialised per
 * key within this process and, on Postgres, across app instances too (a
 * transaction-scoped advisory lock, see PlatformStore.withConfigLock), so two
 * concurrent saves can't drop each other's changes.
 */
import { getPlatformStore, type PlatformStore } from "./store";

const locks = new Map<string, Promise<unknown>>();

export async function readDoc<T>(key: string, fallback: T, store: PlatformStore = getPlatformStore()): Promise<T> {
  return (await store.getConfig<T>(key)) ?? fallback;
}

export function updateDoc<T, R>(key: string, fallback: T, fn: (doc: T) => Promise<{ doc: T; result: R }> | { doc: T; result: R }, store: PlatformStore = getPlatformStore()): Promise<R> {
  const lockKey = `${store.kind}:${key}`;
  const prev = locks.get(lockKey) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      return store.withConfigLock(key, async (tx) => {
        const cur = structuredClone((await tx.getConfig<T>(key)) ?? fallback);
        const { doc, result } = await fn(cur);
        await tx.putConfig(key, doc);
        return result;
      });
    });
  locks.set(lockKey, next);
  const cleanup = () => {
    if (locks.get(lockKey) === next) locks.delete(lockKey);
  };
  next.then(cleanup, cleanup);
  return next;
}
