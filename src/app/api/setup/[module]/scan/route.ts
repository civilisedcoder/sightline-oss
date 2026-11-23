import { getScanStore } from "@/lib/store";
import { runModuleScan } from "@/lib/setup/service";
import { moduleSetupHandler } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/setup/{aws|llm}/scan: the module's first scan, scoped to it
 * (AWS: no AI spend; LLM: no AWS checks). Role secrets stay server-side.
 */
export const POST = moduleSetupHandler(async (_req, m) => runModuleScan(getScanStore(), m));
