import { NextResponse } from "next/server";
import { buildSessionCookie } from "@/lib/auth";
import { disableMfa, mfaRequired, verifyMfa } from "@/lib/auth/mfa";
import { userSub } from "@/lib/auth/users";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, jsonBody } from "@/lib/platform/route-helpers";
import { localUserId } from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/auth/mfa/disable { code | recoveryCode }: turn MFA off (needs a current code). */
export const POST = guarded(async (request, principal) => {
  const id = localUserId(principal);
  if (mfaRequired()) throw new HttpError(400, "MFA is required for local accounts on this install");
  const body = (await jsonBody(request)) as { code?: unknown; recoveryCode?: unknown };
  const r = await verifyMfa(id, body);
  if (!r.ok) throw new HttpError(r.reason === "locked" ? 429 : 400, r.reason === "locked" ? "Too many failed attempts. Try again in 15 minutes." : "Invalid code");
  const u = await disableMfa(id);
  await audit({ action: "user.mfa", actor: actorOf(principal), target: u.email, details: { enabled: false } });
  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", await buildSessionCookie(request, { sub: userSub(u), email: u.email, name: u.name, role: u.role, idp: "password", ver: u.sessionVersion }));
  return res;
}, "MFA disable");
