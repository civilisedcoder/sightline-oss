import { NextResponse } from "next/server";
import { authorizeRequest, type Principal } from "@/lib/auth";
import { CostQueryError } from "@/lib/cost-data/types";
import { isConfigError } from "./config-error";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

/** Authorize (RBAC table), run, and map errors without leaking internals. */
export function guarded(fn: (request: Request, principal: Principal) => Promise<unknown>, label: string) {
  return async (request: Request) => {
    const auth = await authorizeRequest(request);
    if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
    try {
      const out = await fn(request, auth.principal);
      return out instanceof Response ? out : NextResponse.json(out, { headers: { "Cache-Control": "no-store" } });
    } catch (err) {
      if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
      if (err instanceof CostQueryError) return NextResponse.json({ error: err.message }, { status: err.status });
      if (isConfigError(err)) return NextResponse.json({ error: err.message }, { status: (err as { httpStatus?: unknown }).httpStatus === 404 ? 404 : 400 });
      console.error(`[sightline] ${label} failed:`, err instanceof Error ? err.name : "error");
      return NextResponse.json({ error: `${label} failed` }, { status: 500 });
    }
  };
}

export async function jsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, "Body must be JSON");
  }
}

export const actorOf = (p: Principal) => ({ sub: p.sub, email: p.email, role: p.role, via: p.via });

const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** The path segment after `name` (e.g. the id in /api/reports/<id>/send), validated. */
export function idAfter(request: Request, name: string): string {
  const parts = new URL(request.url).pathname.split("/");
  const i = parts.indexOf(name);
  const id = i >= 0 ? decodeURIComponent(parts[i + 1] ?? "") : "";
  if (!ID_RE.test(id)) throw new HttpError(400, "Invalid id");
  return id;
}

export const isDemoRequest = (request: Request) => new URL(request.url).searchParams.get("demo") === "1";
