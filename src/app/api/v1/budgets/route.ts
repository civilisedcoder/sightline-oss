import { budgets, writeBudget } from "@/lib/public-api/data";
import { apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/budgets (budgets:read). */
export const GET = apiKeyHandler("budgets:read", () => budgets(), "budgets");

/** POST /api/v1/budgets (budgets:write). */
export const POST = apiKeyHandler("budgets:write", async (request, key) => writeBudget(await apiJsonBody(request), key), "budgets", 201);
