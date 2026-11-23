import { NextResponse } from "next/server";
import { buildSessionCookie } from "@/lib/auth";
import { readChallenge, verifyMfa } from "@/lib/auth/mfa";
import { userSub } from "@/lib/auth/users";
import { audit, clientIp } from "@/lib/platform/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/auth/mfa/verify { challenge, code } or { challenge, recoveryCode }:
 * second login step. The challenge comes from POST /api/auth/login after a
 * correct password (5 minutes). Wrong codes count towards the lockout.
 */
export async function POST(request: Request) {
  let body: { challenge?: unknown; code?: unknown; recoveryCode?: unknown } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "JSON body required" }, { status: 400 });
  }
  const ip = clientIp(request.headers);
  const u = await readChallenge(body.challenge);
  if (!u) return NextResponse.json({ error: "Sign-in expired. Enter your password again." }, { status: 401 });
  const actor = { sub: userSub(u), email: u.email, role: u.role, via: "password" as const };
  const r = await verifyMfa(u.id, { code: body.code, recoveryCode: body.recoveryCode });
  if (!r.ok) {
    await audit({ action: "auth.mfa-failed", actor, outcome: "denied", details: { reason: r.reason }, ip });
    return r.reason === "locked" ? NextResponse.json({ error: "Too many failed attempts. Try again in 15 minutes." }, { status: 429 }) : NextResponse.json({ error: "Invalid code" }, { status: 401 });
  }
  await audit({ action: "auth.login", actor, details: { mfa: r.usedRecovery ? "recovery-code" : "totp", ...(r.usedRecovery ? { recoveryLeft: r.recoveryLeft } : {}) }, ip });
  const res = NextResponse.json({ ok: true, mustChangePassword: r.user.mustChangePassword, ...(r.usedRecovery ? { recoveryCodesLeft: r.recoveryLeft } : {}) });
  res.headers.set("Set-Cookie", await buildSessionCookie(request, { sub: userSub(r.user), email: r.user.email, name: r.user.name, role: r.user.role, idp: "password", ver: r.user.sessionVersion }));
  return res;
}
