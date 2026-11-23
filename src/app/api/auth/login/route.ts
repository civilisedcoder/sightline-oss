import { NextResponse } from "next/server";
import {
  buildSessionCookie,
  getApiSecret,
  isAuthConfigured,
  secretsMatch,
  SETUP_MESSAGE,
} from "@/lib/auth";
import { loadAccessConfig } from "@/lib/auth/access-config";
import { createChallenge, mfaRequired } from "@/lib/auth/mfa";
import { userSub, verifyLogin } from "@/lib/auth/users";
import { audit, clientIp } from "@/lib/platform/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/auth/login
 *  - { email, password }: per-user local account (scrypt, lockout after 5 failures).
 *  - { secret }: the SIGHTLINE_API_SECRET local admin (constant-time compare).
 * Either sets a signed, httpOnly session cookie. Both are "local login" and
 * follow Admin → Access (SIGHTLINE_BREAK_GLASS=1 re-enables the secret form).
 */
export async function POST(request: Request) {
  if (!isAuthConfigured()) {
    return NextResponse.json({ error: "Auth not configured", detail: SETUP_MESSAGE }, { status: 503 });
  }

  let body: { secret?: unknown; email?: unknown; password?: unknown } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "JSON body required" }, { status: 400 });
  }

  const ip = clientIp(request.headers);
  const access = await loadAccessConfig();
  const breakGlass = process.env.SIGHTLINE_BREAK_GLASS === "1";

  if (body.email !== undefined) {
    const email = String(body.email).trim().toLowerCase().slice(0, 254);
    if (!access.localLogin) {
      await audit({ action: "auth.login-failed", actor: { sub: `email:${email}`, via: "password" }, outcome: "denied", details: { reason: "local login disabled" }, ip });
      return NextResponse.json({ error: "Local login is disabled. Sign in with SSO." }, { status: 403 });
    }
    const r = await verifyLogin(email, body.password);
    if (!r.ok) {
      await audit({ action: "auth.login-failed", actor: { sub: `email:${email}`, via: "password" }, outcome: "denied", details: { reason: r.reason }, ip });
      return r.reason === "locked"
        ? NextResponse.json({ error: "Too many failed attempts. Try again in 15 minutes." }, { status: 429 })
        : NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
    }
    const u = r.user;
    if (u.mfa) {
      // Password was right; the session is only issued after a TOTP or recovery code (POST /api/auth/mfa/verify).
      await audit({ action: "auth.mfa-challenge", actor: { sub: userSub(u), email: u.email, role: u.role, via: "password" }, ip });
      return NextResponse.json({ ok: false, mfaRequired: true, challenge: await createChallenge(u) });
    }
    await audit({ action: "auth.login", actor: { sub: userSub(u), email: u.email, role: u.role, via: "password" }, ip });
    const res = NextResponse.json({ ok: true, mustChangePassword: u.mustChangePassword, mfaSetupRequired: mfaRequired() });
    res.headers.set("Set-Cookie", await buildSessionCookie(request, { sub: userSub(u), email: u.email, name: u.name, role: u.role, idp: "password", ver: u.sessionVersion }));
    return res;
  }

  if (!access.localLogin && !breakGlass) {
    await audit({ action: "auth.login-failed", actor: { sub: "local-admin", via: "local" }, outcome: "denied", details: { reason: "local login disabled" }, ip });
    return NextResponse.json({ error: "Local login is disabled. Sign in with SSO." }, { status: 403 });
  }
  const presented = typeof body.secret === "string" ? body.secret.trim() : "";
  if (!presented || !secretsMatch(presented, getApiSecret()!)) {
    await audit({ action: "auth.login-failed", actor: { sub: "local-admin", via: "local" }, outcome: "denied", ip });
    return NextResponse.json({ error: "Invalid secret" }, { status: 401 });
  }
  await audit({ action: "auth.login", actor: { sub: "local-admin", role: "admin", via: "local" }, ip });

  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", await buildSessionCookie(request));
  return res;
}
