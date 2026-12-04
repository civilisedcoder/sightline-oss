import { NextResponse } from "next/server";
import { buildSessionCookie, isAuthConfigured } from "@/lib/auth";
import { publicBaseUrl } from "@/lib/auth/base-url";
import { mfaRequired } from "@/lib/auth/mfa";
import { createFirstAdmin, FirstRunClosedError, firstRunStatus, UserConfigError, userSub } from "@/lib/auth/users";
import { audit, clientIp } from "@/lib/platform/audit";
import { getPlatformStore } from "@/lib/platform/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * GET /api/auth/setup: { needsSetup } — true while no admin account exists, so
 * the UI shows "Set your admin password" instead of the login form. Reveals
 * nothing else.
 */
export async function GET() {
  const { needsSetup } = await firstRunStatus();
  return NextResponse.json({ needsSetup, authConfigured: isAuthConfigured() }, { headers: NO_STORE });
}

/** Browser requests from another site carry a foreign Origin; refuse them (CSRF / login-CSRF). */
function crossSite(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const allowed = new Set<string>();
  try {
    allowed.add(new URL(request.url).origin);
  } catch {
    /* ignore */
  }
  try {
    allowed.add(new URL(publicBaseUrl(request)).origin);
  } catch {
    /* ignore */
  }
  return !allowed.has(origin);
}

/**
 * POST /api/auth/setup: { email, password, confirmPassword?, name? }
 * First-run only: creates the first admin account and signs it in. Refused
 * (409) once any admin account exists; the check and insert are atomic.
 */
export async function POST(request: Request) {
  if (!isAuthConfigured()) {
    return NextResponse.json(
      { error: "Auth not configured", detail: "Set SIGHTLINE_API_SECRET (used to sign sessions) and restart Sightline, then reload this page." },
      { status: 503, headers: NO_STORE }
    );
  }
  const ip = clientIp(request.headers);
  if (crossSite(request)) {
    await audit({ action: "auth.first-run", actor: { sub: "anonymous" }, outcome: "denied", details: { reason: "cross-site request" }, ip });
    return NextResponse.json({ error: "Cross-site request refused" }, { status: 403, headers: NO_STORE });
  }
  // Bound brute-force / spam on the public endpoint.
  if ((await getPlatformStore().hit(`first-run:${ip ?? "unknown"}`, 15 * 60_000)) > 20) {
    return NextResponse.json({ error: "Too many attempts. Try again later." }, { status: 429, headers: NO_STORE });
  }
  if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
    return NextResponse.json({ error: "JSON body required" }, { status: 415, headers: NO_STORE });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "JSON body required" }, { status: 400, headers: NO_STORE });
  }
  try {
    const u = await createFirstAdmin(body);
    await audit({ action: "auth.first-run", actor: { sub: userSub(u), email: u.email, role: u.role, via: "password" }, target: u.email, ip });
    const res = NextResponse.json({ ok: true, mfaSetupRequired: mfaRequired() }, { headers: NO_STORE });
    res.headers.set("Set-Cookie", await buildSessionCookie(request, { sub: userSub(u), email: u.email, name: u.name, role: u.role, idp: "password", ver: u.sessionVersion }));
    return res;
  } catch (err) {
    if (err instanceof FirstRunClosedError) {
      await audit({ action: "auth.first-run", actor: { sub: "anonymous" }, outcome: "denied", details: { reason: "admin already exists" }, ip });
      return NextResponse.json({ error: err.message }, { status: 409, headers: NO_STORE });
    }
    if (err instanceof UserConfigError) return NextResponse.json({ error: err.message }, { status: 400, headers: NO_STORE });
    console.error("[sightline] first-run setup failed:", err instanceof Error ? err.name : "error");
    return NextResponse.json({ error: "Setup failed" }, { status: 500, headers: NO_STORE });
  }
}
