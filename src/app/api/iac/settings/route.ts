/** Enterprise route: the handler lives in ee/routes/api/iac/settings/route.ts (see src/lib/plugins/contract.ts). */
import { eeRoute } from "@/lib/plugins/ee";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = eeRoute("api/iac/settings", "GET");
export const PUT = eeRoute("api/iac/settings", "PUT");
