import { NextResponse } from "next/server";
import { HttpError } from "@/lib/platform/route-helpers";
import { FocusImportError } from "./focus";
import { CustomProviderError, isProviderId } from "./store";

/** Map module errors to responses: validation problems are 4xx with line-numbered detail. */
export async function handled<T>(fn: () => Promise<T>): Promise<T | Response> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof FocusImportError) return NextResponse.json({ error: e.message, errors: e.errors }, { status: 422, headers: { "Cache-Control": "no-store" } });
    if (e instanceof CustomProviderError) throw new HttpError(e.status, e.message);
    throw e;
  }
}

/** The provider id in /api/custom-providers/<id>[/...]. */
export function providerIdOf(request: Request): string {
  const parts = new URL(request.url).pathname.split("/");
  const id = decodeURIComponent(parts[parts.indexOf("custom-providers") + 1] ?? "");
  if (!isProviderId(id)) throw new HttpError(400, "Invalid provider id");
  return id;
}
