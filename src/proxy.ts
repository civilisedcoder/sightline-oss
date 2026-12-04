import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { classifyPath, isRemovedMarketingPath } from "@/lib/auth/route-access";
import { isRole, requiredRole, roleAtLeast, type Role } from "@/lib/auth/rbac";
import { SESSION_COOKIE, constantTimeEqualEdge, verifySessionToken } from "@/lib/auth/session";
import { eeFeatureForPath } from "@/lib/licensing/features";
import { featureNotLicensedBody, isFeatureEnabled } from "@/lib/licensing/gate";

function extractPresentedSecret(request: NextRequest): string | null {
  const auth = request.headers.get("authorization");
  if (auth) {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match?.[1]) return match[1].trim();
  }
  const headerSecret = request.headers.get("x-sightline-secret");
  if (headerSecret?.trim()) return headerSecret.trim();
  return null;
}

/** Caller's role, or null when unauthenticated. API secret and legacy sessions are admin. */
async function callerRole(request: NextRequest, secret: string): Promise<Role | null> {
  const presented = extractPresentedSecret(request);
  if (presented !== null) return (await constantTimeEqualEdge(presented, secret)) ? "admin" : null;
  // Signed session cookie only; legacy raw-secret cookies fail verification.
  const session = await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!session.ok) return null;
  const idp = session.payload.idp;
  // Role from the token; Node handlers re-check password users against the store.
  if (idp === "oidc" || idp === "password" || idp === "saml") return isRole(session.payload.role) ? session.payload.role : null;
  return "admin";
}

/**
 * Default-deny gate. Only `/` (which redirects), `/setup/admin` (first run),
 * `/login`, the docs and API explorer, the auth APIs and static assets are
 * public (see classifyPath). API routes still enforce auth in their
 * handlers too (defence in depth); here they get JSON 401/503, pages redirect
 * to /login.
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // Open-core gate first, so it also covers paths that are otherwise public
  // (API keys, ingest tokens, SSO callbacks). It only ever adds a denial.
  const feature = eeFeatureForPath(pathname);
  if (feature && !(await isFeatureEnabled(feature))) {
    if (pathname.startsWith("/api/")) return NextResponse.json(featureNotLicensedBody(feature), { status: 402 });
    const url = request.nextUrl.clone();
    url.pathname = "/app";
    url.search = "";
    url.searchParams.set("feature", feature);
    return NextResponse.redirect(url);
  }
  // Removed marketing pages go to the docs (product/pricing live on the SignalCost website).
  if (isRemovedMarketingPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/docs";
    url.search = "";
    return NextResponse.redirect(url);
  }
  const access = classifyPath(pathname);
  if (access === "public") return NextResponse.next();

  const secret = process.env.SIGHTLINE_API_SECRET?.trim();
  const role = secret ? await callerRole(request, secret) : null;
  if (role) {
    // RBAC (handlers re-check with the same table and audit denials).
    if (access === "private-api") {
      const need = requiredRole(pathname, request.method);
      if (isRole(need) && !roleAtLeast(role, need)) {
        return NextResponse.json({ error: "Forbidden", detail: `This action needs the ${need} role; you are ${role}.` }, { status: 403 });
      }
    } else if ((pathname === "/admin" || pathname.startsWith("/admin/")) && role !== "admin") {
      const url = request.nextUrl.clone();
      url.pathname = "/app";
      url.search = "?forbidden=admin";
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  if (access === "private-api") {
    return secret
      ? NextResponse.json(
          {
            error: "Unauthorized",
            detail:
              "Provide Authorization: Bearer <SIGHTLINE_API_SECRET>, x-sightline-secret header, or log in at /login.",
          },
          { status: 401 }
        )
      : NextResponse.json(
          {
            error: "Auth not configured",
            detail:
              "Set the SIGHTLINE_API_SECRET environment variable before using Sightline. See README (Auth).",
          },
          { status: 503 }
        );
  }

  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  url.searchParams.set("next", pathname);
  if (!secret) url.searchParams.set("setup", "1");
  return NextResponse.redirect(url);
}

export const config = {
  // Run on everything except Next's static/image pipeline; classifyPath decides.
  matcher: ["/((?!_next/static|_next/image).*)"],
};
