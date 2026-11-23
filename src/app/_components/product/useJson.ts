"use client";

import { useCallback, useState } from "react";
import { useLoadEffect } from "@/app/_components/product/hooks";

/** Fetch JSON from an API route with loading/error state; reloads when url changes. */
export function useJson<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(url, { cache: "no-store" });
      const body = (await res.json()) as T & { error?: string };
      if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
      setData(body);
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [url]);
  useLoadEffect(() => reload(), [reload]);
  return { data, error, loading, reload };
}
