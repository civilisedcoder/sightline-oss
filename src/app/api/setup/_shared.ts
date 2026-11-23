import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import { SetupError } from "@/lib/setup/service";
import { SetupPatchError, isSetupModuleId, type SetupModuleId } from "@/lib/setup/state";
import { ScanInProgressError } from "@/lib/store/scan-lock";

type ModuleCtx = { params: Promise<{ module: string }> };

/** Auth-gated handler wrapper with safe error mapping (no stack traces or secrets). */
export function setupHandler(fn: (request: Request) => Promise<unknown>) {
  return async (request: Request) => {
    const auth = await authorizeRequest(request);
    if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
    return run(() => fn(request));
  };
}

/** Same, for /api/setup/[module]/…: rejects unknown modules with 404 (after auth). */
export function moduleSetupHandler(fn: (request: Request, moduleId: SetupModuleId) => Promise<unknown>) {
  return async (request: Request, ctx: ModuleCtx) => {
    const auth = await authorizeRequest(request);
    if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
    const { module } = await ctx.params;
    if (!isSetupModuleId(module)) return NextResponse.json({ error: "Unknown module. Setup exists for aws and llm." }, { status: 404 });
    return run(() => fn(request, module));
  };
}

async function run(fn: () => Promise<unknown>) {
  try {
    return NextResponse.json(await fn(), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof SetupPatchError) return NextResponse.json({ error: err.message }, { status: 400 });
    if (err instanceof SetupError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof ScanInProgressError) return NextResponse.json({ error: "Scan in progress", runId: err.runId }, { status: 409 });
    console.error("[sightline] setup failed:", err instanceof Error ? err.name : "error");
    return NextResponse.json({ error: "Setup request failed" }, { status: 500 });
  }
}

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new SetupPatchError("Body must be JSON");
  }
}
