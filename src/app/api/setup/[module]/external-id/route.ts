import { getScanStore } from "@/lib/store";
import { issueExternalId } from "@/lib/setup/service";
import { moduleSetupHandler } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/setup/{aws|llm}/external-id: new ExternalId for that module's role; sealed at rest, full value returned once. */
export const POST = moduleSetupHandler(async (_req, m) => issueExternalId(getScanStore(), m));
