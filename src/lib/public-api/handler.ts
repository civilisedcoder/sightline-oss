import { NextResponse } from "next/server";
import { audit, clientIp } from "@/lib/platform/audit";
import { isConfigError } from "@/lib/platform/config-error";
import { type ApiKeyRecord, type ApiScope, rateLimited, verifyApiKey } from "./keys";

const UNAUTH = { error: "Unauthorized", detail: "Provide Authorization: Bearer <slk_ API key>. Create keys in Admin → API keys." };

export function bearer(headers: Headers): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(headers.get("authorization")?.trim() ?? "");
  return m?.[1] ?? null;
}

/** Authenticate an API key, check its scope and rate limit. */
export async function apiKeyAuth(request: Request, scope: ApiScope | null): Promise<{ ok: true; key: ApiKeyRecord } | { ok: false; res: Response }> {
  const key = await verifyApiKey(bearer(request.headers));
  if (!key) return { ok: false, res: NextResponse.json(UNAUTH, { status: 401, headers: { "WWW-Authenticate": "Bearer" } }) };
  if (await rateLimited(key.id)) return { ok: false, res: NextResponse.json({ error: "Rate limited", detail: "120 requests a minute per key, across all instances." }, { status: 429, headers: { "Retry-After": "60" } }) };
  if (scope && !key.scopes.includes(scope)) {
    await audit({ action: "auth.denied", actor: { sub: `apikey:${key.id}`, via: "api-key" }, target: `${request.method} ${new URL(request.url).pathname}`, outcome: "denied", details: { required: scope }, ip: clientIp(request.headers) });
    return { ok: false, res: NextResponse.json({ error: "Forbidden", detail: `This key lacks the ${scope} scope.` }, { status: 403 }) };
  }
  return { ok: true, key };
}

export class QueryError extends Error {}
export class ApiHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Optional per-line validation errors (e.g. CSV import, 422). */
    readonly errors?: string[]
  ) {
    super(message);
  }
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** Path segment after `name` (e.g. id in /api/v1/reports/<id>), validated. */
export function apiIdAfter(request: Request, name: string): string {
  const parts = new URL(request.url).pathname.split("/");
  const i = parts.indexOf(name);
  const id = i >= 0 ? decodeURIComponent(parts[i + 1] ?? "") : "";
  if (!ID_RE.test(id)) throw new ApiHttpError(400, "Invalid id");
  return id;
}

export async function apiJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ApiHttpError(400, "Body must be JSON");
  }
}

export const apiActor = (key: ApiKeyRecord) => ({ sub: `apikey:${key.id}`, via: "api-key" as const });

function mapError(err: unknown, label: string): Response {
  if (err instanceof ApiHttpError) return NextResponse.json(err.errors ? { error: err.message, errors: err.errors } : { error: err.message }, { status: err.status });
  if (err instanceof QueryError) return NextResponse.json({ error: err.message }, { status: 400 });
  if (isConfigError(err)) {
    const status = (err as { httpStatus?: unknown }).httpStatus === 404 ? 404 : 400;
    return NextResponse.json({ error: err.message }, { status });
  }
  console.error(`[sightline] public API ${label} failed:`, err instanceof Error ? err.name : "error");
  return NextResponse.json({ error: `${label} failed` }, { status: 500 });
}

/** GET/POST/PUT/DELETE handler guarded by an API key scope. */
export function apiKeyHandler(scope: ApiScope | null, fn: (request: Request, key: ApiKeyRecord) => Promise<unknown>, label: string, status = 200) {
  return async (request: Request) => {
    const a = await apiKeyAuth(request, scope);
    if (!a.ok) return a.res;
    try {
      const out = await fn(request, a.key);
      if (out instanceof Response) return out;
      return NextResponse.json(out, { status, headers: { "Cache-Control": "no-store" } });
    } catch (err) {
      return mapError(err, label);
    }
  };
}

/** Optional numeric query parameter. */
export function num(url: URL, name: string, min: number, max: number): number | undefined {
  const v = url.searchParams.get(name);
  if (v === null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new QueryError(`${name} must be a number between ${min} and ${max}`);
  return n;
}

export function word(url: URL, name: string): string | undefined {
  const v = url.searchParams.get(name);
  if (v === null || v === "") return undefined;
  if (!/^[a-z-]{1,40}$/.test(v)) throw new QueryError(`Invalid ${name}`);
  return v;
}
