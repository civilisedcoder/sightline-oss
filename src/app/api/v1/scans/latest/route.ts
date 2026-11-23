import { latestScan } from "@/lib/public-api/data";
import { apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/scans/latest (scans:read). */
export const GET = apiKeyHandler("scans:read", () => latestScan(), "latest scan");
