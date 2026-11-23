"use client";

import { useCallback, useEffect, useState } from "react";
import type { ScanResult, ScanRun } from "@/lib/scan-engine/types";
import { useLoadEffect } from "@/app/_components/product/hooks";

async function readError(res: Response): Promise<string> {
  const data = (await res.json().catch(() => ({}))) as { detail?: string; error?: string };
  return data.detail ?? data.error ?? `Request failed (${res.status})`;
}

export interface LatestScanResponse {
  result: ScanResult | null;
  running: { runId: string; startedAt: string } | null;
  store?: string;
}

/** Thrown for 409: a scan for this scope is already running. */
export class ScanBusyError extends Error {
  constructor(readonly runId: string) {
    super(`A scan is already running (run ${runId.slice(0, 8)}). Showing the last stored results; try again when it finishes.`);
  }
}

/** GET /api/scan/latest (stored results; never triggers a scan). */
export async function fetchLatestScan(query = ""): Promise<LatestScanResponse> {
  const res = await fetch(`/api/scan/latest${query ? `?${query}` : ""}`, { cache: "no-store" });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as LatestScanResponse;
}

/** POST /api/scan with a JSON body; throws ScanBusyError on 409. */
export async function postScan(body: Record<string, unknown> = {}): Promise<ScanResult> {
  const res = await fetch("/api/scan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 409) {
    const data = (await res.json().catch(() => ({}))) as { runId?: string };
    throw new ScanBusyError(data.runId ?? "unknown");
  }
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as ScanResult;
}

/**
 * Loads the latest stored scan on mount; `run()` triggers a new scan (POST).
 * `initialised` is false until the first load finishes (to avoid flashing the empty state).
 */
export function useScan(module?: "aws" | "llm") {
  const [result, setResult] = useState<ScanResult | null>(null);
  const [initialised, setInitialised] = useState(false);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState<LatestScanResponse["running"]>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const data = await fetchLatestScan(module ? `module=${module}` : "");
      setResult(data.result);
      setRunning(data.running);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setInitialised(true);
    }
  }, [module]);
  const run = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setResult(await postScan(module ? { module } : {}));
      setRunning(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [module]);
  useLoadEffect(() => load(), [load]);
  return { result, initialised, loading, running, error, run, reload: load };
}

/** "5 minutes ago" style label for the last scan time. */
export function lastScannedLabel(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "unknown";
  const s = Math.max(0, Math.round((now - t) / 1000));
  const abs = new Date(t).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
  if (s < 60) return `just now (${abs})`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago (${abs})`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"} ago (${abs})`;
  return abs;
}

/** Loads GET /api/scan/runs. */
export function useScanRuns(limit = 20) {
  const [runs, setRuns] = useState<ScanRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(`/api/scan/runs?limit=${limit}`);
      if (!res.ok) throw new Error(await readError(res));
      setRuns(((await res.json()) as { runs: ScanRun[] }).runs);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [limit]);
  useLoadEffect(() => reload(), [reload]);
  return { runs, error, reload };
}

/** Whether an LLM provider is configured (Explain is optional). */
export function useAiEnabled() {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    void fetch("/api/llm-config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { config?: { enabled?: boolean } } | null) => setEnabled(Boolean(d?.config?.enabled)))
      .catch(() => setEnabled(false));
  }, []);
  return enabled;
}
