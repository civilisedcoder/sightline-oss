import { NextResponse } from "next/server";
import { buildSessionCookie } from "@/lib/auth";
import { confirmEnrolment } from "@/lib/auth/mfa";
import { getUser, userSub } from "@/lib/auth/users";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, jsonBody } from "@/lib/platform/route-helpers";
import { localUserId } from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/auth/mfa/enable { code }: confirm setup. Returns recovery codes once; other sessions end, this one is renewed. */
export const POST = guarded(async (request, principal) => {
  const id = localUserId(principal);
  const body = (await jsonBody(request)) as { code?: unknown };
  const { recoveryCodes } = await confirmEnrolment(id, body.code);
  const u = (await getUser(id))!;
  await audit({ action: "user.mfa", actor: actorOf(principal), target: u.email, details: { enabled: true } });
  const res = NextResponse.json({ ok: true, recoveryCodes });
  res.headers.set("Set-Cookie", await buildSessionCookie(request, { sub: userSub(u), email: u.email, name: u.name, role: u.role, idp: "password", ver: u.sessionVersion }));
  return res;
}, "MFA enable");
