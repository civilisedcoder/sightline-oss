"use client";

/**
 * Small data hooks that keep components within the React Compiler lint rules
 * (no synchronous setState in effect bodies, no refs read during render).
 */
import { useEffect, useState, useSyncExternalStore, type DependencyList } from "react";
import { api } from "@/app/_components/admin/api";

/**
 * Run an async loader when `deps` change (on mount for []). The loader must
 * only set state after it awaits (from the fetched result), never before.
 * List every value the loader reads in `deps` (not lint-checked).
 */
export function useLoadEffect(load: () => unknown, deps: DependencyList) {
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void load(), deps);
}

/**
 * GET `url` (null = idle) and keep the result keyed by URL, so a new URL shows
 * no stale data or error without resetting state inside the effect.
 */
export function useKeyedFetch<T>(url: string | null): { data: T | null; error: string | null } {
  const [state, setState] = useState<{ url: string; data: T | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    api<T>(url).then(
      (data) => live && setState({ url, data, error: null }),
      (e: Error) => live && setState({ url, data: null, error: e.message })
    );
    return () => {
      live = false;
    };
  }, [url]);
  return state && url && state.url === url ? { data: state.data, error: state.error } : { data: null, error: null };
}

const noopSubscribe = () => () => undefined;

/** A query-string parameter of the current page (null on the server). */
export function useQueryParam(name: string): string | null {
  return useSyncExternalStore(
    noopSubscribe,
    () => new URLSearchParams(window.location.search).get(name),
    () => null
  );
}

let mePromise: Promise<{ role?: string } | null> | null = null;
/** The signed-in role (fetched once per page load); undefined while loading, null when signed out. */
export function useRole(): string | null | undefined {
  const { data, error } = useKeyedFetch<{ role?: string }>("/api/auth/me");
  if (error) return null;
  return data ? data.role ?? null : undefined;
}
/** Promise form of useRole for loaders. */
export function fetchRole(): Promise<string | null> {
  mePromise ??= fetch("/api/auth/me", { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<{ role?: string }>) : null), () => null);
  return mePromise.then((m) => m?.role ?? null);
}
