/** Enterprise route: the handler lives in ee/routes/api/otlp/v1/[signal]/route.ts (see src/lib/plugins/contract.ts). */
import { eeRoute } from "@/lib/plugins/ee";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = eeRoute("api/otlp/v1/[signal]", "POST");
