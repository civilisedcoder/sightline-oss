import { getScanStore } from "@/lib/store";
import { moduleSetupStatus, patchAwsSetup, patchLlmSetup } from "@/lib/setup/service";
import { moduleSetupHandler, readJson } from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/setup/{aws|llm}: that module's guide state, checklist and role templates (no secrets). */
export const GET = moduleSetupHandler(async (_req, m) => moduleSetupStatus(getScanStore(), m));

/** PUT /api/setup/{aws|llm}: validated patch for that module only (enabled, step, fields). */
export const PUT = moduleSetupHandler(async (request, m) => {
  const body = await readJson(request);
  return m === "aws" ? patchAwsSetup(getScanStore(), body) : patchLlmSetup(getScanStore(), body);
});
