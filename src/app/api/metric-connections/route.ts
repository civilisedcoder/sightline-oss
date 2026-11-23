/** Enterprise route: the handler lives in ee/routes/api/metric-connections/route.ts (see src/lib/plugins/contract.ts). */
import { eeRoute } from "@/lib/plugins/ee";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = eeRoute("api/metric-connections", "GET");
export const POST = eeRoute("api/metric-connections", "POST");
