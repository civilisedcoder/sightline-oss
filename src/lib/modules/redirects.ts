/**
 * Legacy single-module routes → module route space. Pure and alias-free so
 * next.config.ts can import it. Each entry also covers sub-paths.
 */
export const LEGACY_ROUTE_MAP: Readonly<Record<string, string>> = {
  "/opportunities": "/aws/opportunities",
  "/findings": "/aws/findings",
  "/scans": "/aws/scans",
  "/accounts": "/aws/accounts",
  "/connect": "/aws/connect",
  "/ai-spend": "/llm",
  "/settings": "/llm/settings",
};

export interface NextRedirect {
  source: string;
  destination: string;
  permanent: boolean;
}

/** Redirect rules for next.config (exact path and any sub-path). */
export function legacyRedirects(): NextRedirect[] {
  return Object.entries(LEGACY_ROUTE_MAP).flatMap(([from, to]) => [
    { source: from, destination: to, permanent: true },
    { source: `${from}/:path*`, destination: `${to}/:path*`, permanent: true },
  ]);
}

/** Where a legacy path now lives, or null if it is not a legacy path. */
export function resolveLegacyPath(pathname: string): string | null {
  for (const [from, to] of Object.entries(LEGACY_ROUTE_MAP)) {
    if (pathname === from) return to;
    if (pathname.startsWith(`${from}/`)) return `${to}${pathname.slice(from.length)}`;
  }
  return null;
}
