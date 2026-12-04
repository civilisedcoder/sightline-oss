import { getScanStore } from "@/lib/store";
import { roleKit } from "@/lib/setup/service";
import { moduleSetupHandler } from "../../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/setup/{aws|llm}/role-kit (admin): everything the CloudFormation and
 * manual-console tabs need, including the stored External ID so it can be
 * prefilled after a page reload. Audited; never cached.
 */
export const GET = moduleSetupHandler(async (req, m) => roleKit(getScanStore(), m, req));
