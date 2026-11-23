import { NextResponse } from "next/server";
import { clearAuthCookie, identifyRequest } from "@/lib/auth";
import { audit, clientIp } from "@/lib/platform/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/auth/logout — clear the session cookie. */
export async function POST(request: Request) {
  const who = await identifyRequest(request);
  if (who && who !== "no-secret") {
    const p = who.principal;
    await audit({ action: "auth.logout", actor: { sub: p.sub, email: p.email, role: p.role, via: p.via }, ip: clientIp(request.headers) });
  }
  const res = NextResponse.json({ ok: true });
  res.headers.set("Set-Cookie", clearAuthCookie(request));
  return res;
}
