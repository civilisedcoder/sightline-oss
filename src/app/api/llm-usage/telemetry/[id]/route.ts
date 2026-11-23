/** Enterprise route: the handler lives in ee/routes/api/llm-usage/telemetry/[id]/route.ts (see src/lib/plugins/contract.ts). */
import { eeRoute } from "@/lib/plugins/ee";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = eeRoute("api/llm-usage/telemetry/[id]", "DELETE");
