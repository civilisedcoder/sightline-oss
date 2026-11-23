/**
 * Loads the Enterprise plugin if this build includes ee/ (see contract.ts).
 * Dynamic import keeps module cycles out (ee imports core freely).
 */
import { NextResponse } from "next/server";
import type { EePlugin, RouteHandler, RouteModule } from "./contract";

let loaded: Promise<EePlugin | null> | null = null;

export function loadEe(): Promise<EePlugin | null> {
  return (loaded ??= import("@ee-entry/plugin").then((m) => (m.default as EePlugin | null) ?? null));
}

/** True when this build includes the Enterprise edition (licence not considered). */
export async function hasEe(): Promise<boolean> {
  return (await loadEe()) !== null;
}

export const NOT_IN_EDITION = { error: "Not available", detail: "This feature is part of Sightline Enterprise and is not included in this build." };

/**
 * A route handler that delegates to the Enterprise route of the same key.
 * Without ee/ it answers 404. The licence gate runs earlier, in the proxy.
 */
export function eeRoute(key: string, method: keyof RouteModule): RouteHandler {
  return async (request, context) => {
    const h = (await loadEe())?.routes[key]?.[method];
    if (!h) return NextResponse.json(NOT_IN_EDITION, { status: 404 });
    return h(request, context);
  };
}
