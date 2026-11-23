import { opportunities } from "@/lib/public-api/data";
import { apiKeyHandler, num, word } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/opportunities?limit=&minMonthlySaving=&status= (opportunities:read). */
export const GET = apiKeyHandler("opportunities:read", async (request) => {
  const u = new URL(request.url);
  return opportunities({ limit: num(u, "limit", 1, 500), minMonthlySaving: num(u, "minMonthlySaving", 0, 1e9), status: word(u, "status") });
}, "opportunities");
