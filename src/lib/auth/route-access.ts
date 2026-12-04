/**
 * Which paths are public vs gated. Pure (no Next imports) so it is unit-tested
 * and shared by middleware.
 *
 * Public: first-run setup `/setup/admin` (only creates the first admin), `/login`,
 * the docs (`/docs`, `/docs/api/explorer`), the OpenAPI description and API explorer
 * assets, dashboard share links (`/share/<token>`, token checked by the page),
 * the login/logout/first-run APIs, the data-free health probe, and static
 * assets. Everything else — every app page and every other /api/* route —
 * requires a session or SIGHTLINE_API_SECRET.
 */

export type RouteAccess = "public" | "private-page" | "private-api";

// `/`: the root page itself redirects (signed in → /app, no admin yet → /setup/admin, else /login).
const PUBLIC_PAGES = ["/", "/setup/admin", "/login", "/docs"];
/** No session needed: login flows, first-run setup, and the cron endpoint (it verifies its own signed token). */
const PUBLIC_API = ["/api/auth/setup", "/api/auth/login", "/api/auth/mfa/verify", "/api/auth/logout", "/api/auth/oidc/login", "/api/auth/oidc/callback", "/api/auth/saml/login", "/api/auth/saml/acs", "/api/auth/saml/metadata", "/api/cron/run", "/api/health"];
/** /vendor/swagger-ui/: the API explorer's bundled Swagger UI (scripts/copy-swagger-ui.mjs). */
const PUBLIC_PREFIXES = ["/_next/", "/vendor/swagger-ui/"];
const PUBLIC_FILES = ["/favicon.ico", "/robots.txt", "/sitemap.xml", "/icon.svg"];
/** Removed marketing pages: next.config redirects them to /docs (no content of their own). */
const REDIRECTED_PAGES = ["/demo", "/pricing", "/product"];

function normalise(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) return pathname.replace(/\/+$/, "") || "/";
  return pathname;
}

export function classifyPath(rawPathname: string): RouteAccess {
  const pathname = normalise(rawPathname);
  if (pathname === "/api" || pathname.startsWith("/api/")) {
    // The public API and MCP server authenticate scoped API keys in the handler.
    if (pathname === "/api/mcp" || pathname.startsWith("/api/v1/")) return "public";
    // External dashboard share links: the handler verifies the share token.
    if (/^\/api\/share\/[^/]+\/pdf$/.test(pathname)) return "public";
    // OTLP ingest: the handler verifies the telemetry connection token.
    if (/^\/api\/otlp\/v1\/[^/]+$/.test(pathname)) return "public";
    // Kong AI Gateway http-log ingest: the handler verifies the Kong connection token.
    if (pathname === "/api/kong/v1/log") return "public";
    return PUBLIC_API.includes(pathname) ? "public" : "private-api";
  }
  if (PUBLIC_PAGES.includes(pathname)) return "public";
  if (REDIRECTED_PAGES.includes(pathname) || pathname.startsWith("/demo/")) return "public";
  if (pathname.startsWith("/docs/")) return "public";
  if (/^\/screenshots\/[a-z0-9-]+\.webp$/.test(pathname)) return "public";
  // Share link pages (/share/<token>): the page resolves the token itself.
  if (/^\/share\/[^/]+$/.test(pathname)) return "public";
  if (PUBLIC_FILES.includes(pathname)) return "public";
  if (PUBLIC_PREFIXES.some((p) => pathname.startsWith(p))) return "public";
  return "private-page";
}

/**
 * Post-login redirect target from `?next=`. Only same-origin relative paths
 * are allowed ("/x"), so `//evil.com`, `/\evil.com` or absolute URLs can't
 * turn the login page into an open redirect.
 */
export function safeNextPath(raw: string | null | undefined, fallback = "/app"): string {
  const v = (raw ?? "").trim();
  if (!v.startsWith("/") || v.startsWith("//") || v.includes("\\") || /[\u0000-\u001f]/.test(v)) return fallback;
  const target = v.split(/[?#]/)[0]!;
  if (classifyPath(target) === "public" || target === "/" || target === "/setup/admin") return fallback;
  return v;
}

/** /demo, /pricing, /product (and /demo/*): removed marketing pages, redirected to /docs by the proxy. */
export function isRemovedMarketingPath(rawPathname: string): boolean {
  const pathname = normalise(rawPathname);
  return REDIRECTED_PAGES.includes(pathname) || pathname.startsWith("/demo/");
}
