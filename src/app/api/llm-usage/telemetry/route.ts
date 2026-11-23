/** Enterprise route: the handler lives in ee/routes/api/llm-usage/telemetry/route.ts (see src/lib/plugins/contract.ts). */
import { eeRoute } from "@/lib/plugins/ee";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = eeRoute("api/llm-usage/telemetry", "GET");
export const POST = eeRoute("api/llm-usage/telemetry", "POST");
