/** Enterprise route: the handler lives in ee/routes/api/iac/repos/[id]/route.ts (see src/lib/plugins/contract.ts). */
import { eeRoute } from "@/lib/plugins/ee";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = eeRoute("api/iac/repos/[id]", "PUT");
