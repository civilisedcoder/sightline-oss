/** Enterprise route: the handler lives in ee/routes/api/iac/connections/bitbucket/route.ts (see src/lib/plugins/contract.ts). */
import { eeRoute } from "@/lib/plugins/ee";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = eeRoute("api/iac/connections/bitbucket", "POST");
