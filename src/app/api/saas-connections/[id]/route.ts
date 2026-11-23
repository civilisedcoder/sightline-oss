/** Enterprise route: the handler lives in ee/routes/api/saas-connections/[id]/route.ts (see src/lib/plugins/contract.ts). */
import { eeRoute } from "@/lib/plugins/ee";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = eeRoute("api/saas-connections/[id]", "PUT");
export const DELETE = eeRoute("api/saas-connections/[id]", "DELETE");
