/** Enterprise route: the handler lives in ee/routes/api/gross-margin/route.ts (see src/lib/plugins/contract.ts). */
import { eeRoute } from "@/lib/plugins/ee";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = eeRoute("api/gross-margin", "GET");
