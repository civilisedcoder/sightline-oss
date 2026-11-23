import { loadAccessConfig, publicAccessView, updateAccessConfig, PROVIDER_HINTS } from "@/lib/auth/access-config";
import { publicBaseUrl } from "@/lib/auth/base-url";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const hints = Object.fromEntries(Object.entries(PROVIDER_HINTS).map(([k, v]) => [k, { label: v.label, issuerExample: v.issuerExample, groupsClaim: v.groupsClaim }]));

/** GET /api/admin/access: SSO + role mapping (client secret never returned). */
export const GET = guarded(async (request) => ({ ...publicAccessView(await loadAccessConfig()), providers: hints, redirectUri: `${publicBaseUrl(request)}/api/auth/oidc/callback` }), "Access config");

/** PUT /api/admin/access: update SSO / role mapping / local login. */
export const PUT = guarded(async (request, principal) => {
  const next = await updateAccessConfig(await jsonBody(request));
  await audit({ action: "config.access", actor: actorOf(principal), details: { sso: Boolean(next.oidc?.enabled), provider: next.oidc?.provider ?? null, localLogin: next.localLogin, admins: next.roleMapping.admins.length, defaultRole: next.roleMapping.defaultRole } });
  return { ...publicAccessView(next), providers: hints, redirectUri: `${publicBaseUrl(request)}/api/auth/oidc/callback` };
}, "Access config");
