import { NextResponse } from "next/server";
import { buildSessionCookie } from "@/lib/auth";
import { changeOwnPassword, userSub } from "@/lib/auth/users";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/auth/password { current, next }: change your own password
 * (local accounts only). Other sessions are signed out; this one is renewed.
 */
export const POST = guarded(async (request, principal) => {
  if (principal.via !== "password") throw new HttpError(400, "Only local accounts have a Sightline password (SSO users change it at their identity provider)");
  const body = (await jsonBody(request)) as { current?: unknown; next?: unknown };
  const u = await changeOwnPassword(principal.sub.slice(5), body.current, body.next);
  await audit({ action: "user.password", actor: actorOf(principal), target: u.email, details: { self: true } });
  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", await buildSessionCookie(request, { sub: userSub(u), email: u.email, name: u.name, role: u.role, idp: "password", ver: u.sessionVersion }));
  return res;
}, "Change password");
