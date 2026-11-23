/**
 * In-process guard so concurrent scans for the same scope don't stack.
 * (Per server process; a multi-instance deployment needs the async worker queue.)
 */

const globalKey = "__sightlineScanLocks" as const;
const g = globalThis as typeof globalThis & { [globalKey]?: Map<string, { runId: string; startedAt: string }> };
const locks = (g[globalKey] ??= new Map());

export class ScanInProgressError extends Error {
  constructor(
    readonly scopeKey: string,
    readonly runId: string,
    readonly startedAt: string
  ) {
    super(`A scan is already running for this scope (run ${runId})`);
    this.name = "ScanInProgressError";
  }
}

/** Lock key from the request (before the scan resolves its connection). */
export function requestScopeKey(input: { scope?: string; connectionId?: string; module?: string }): string {
  return `${input.module || "all"}|${input.scope || "auto"}|${input.connectionId || "active"}`;
}

export function runningScan(scopeKey: string) {
  return locks.get(scopeKey);
}

export function runningScans() {
  return [...locks.entries()].map(([scopeKey, v]) => ({ scopeKey, ...v }));
}

/** Run `fn` holding the scope lock; throws ScanInProgressError if held. */
export async function withScanLock<T>(scopeKey: string, runId: string, fn: () => Promise<T>): Promise<T> {
  const held = locks.get(scopeKey);
  if (held) throw new ScanInProgressError(scopeKey, held.runId, held.startedAt);
  locks.set(scopeKey, { runId, startedAt: new Date().toISOString() });
  try {
    return await fn();
  } finally {
    if (locks.get(scopeKey)?.runId === runId) locks.delete(scopeKey);
  }
}
