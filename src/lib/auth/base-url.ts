/** Shared by core routes (share links, report links, cron) and the SSO flows. */
/** Public base URL for redirect URIs: SIGHTLINE_PUBLIC_URL, else the request origin. */
export function publicBaseUrl(request: Request): string {
  const env = process.env.SIGHTLINE_PUBLIC_URL?.trim().replace(/\/+$/, "");
  if (env && /^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(env)) return env;
  return new URL(request.url).origin;
}
