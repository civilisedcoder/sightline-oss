import { getScanStore } from "@/lib/store";
import { testModule } from "@/lib/setup/service";
import { moduleSetupHandler } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/setup/{aws|llm}/test: assume that module's role and run its read-only permission probes. */
export const POST = moduleSetupHandler(async (_req, m) => testModule(getScanStore(), m));
