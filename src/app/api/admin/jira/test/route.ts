/** Enterprise route: the handler lives in ee/routes/api/admin/jira/test/route.ts (see src/lib/plugins/contract.ts). */
import { eeRoute } from "@/lib/plugins/ee";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = eeRoute("api/admin/jira/test", "POST");
