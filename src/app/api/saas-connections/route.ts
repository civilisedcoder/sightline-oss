/** Enterprise route: the handler lives in ee/routes/api/saas-connections/route.ts (see src/lib/plugins/contract.ts). */
import { eeRoute } from "@/lib/plugins/ee";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = eeRoute("api/saas-connections", "GET");
export const POST = eeRoute("api/saas-connections", "POST");
