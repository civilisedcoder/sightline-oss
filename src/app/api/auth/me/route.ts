import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/auth/me: the signed-in principal (no tokens). */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
  const { sub, email, name, role, via, mfaPending } = auth.principal;
  return NextResponse.json({ sub, email, name, role, via, ...(mfaPending ? { mfaPending } : {}) });
}
