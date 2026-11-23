import { budgetById, removeBudget, writeBudget } from "@/lib/public-api/data";
import { apiIdAfter, apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/budgets/<id> (budgets:read). */
export const GET = apiKeyHandler("budgets:read", (request) => budgetById(apiIdAfter(request, "budgets")), "budget");

/** PUT /api/v1/budgets/<id> (budgets:write). */
export const PUT = apiKeyHandler("budgets:write", async (request, key) => writeBudget(await apiJsonBody(request), key, apiIdAfter(request, "budgets")), "budget");

/** DELETE /api/v1/budgets/<id> (budgets:write). */
export const DELETE = apiKeyHandler("budgets:write", (request, key) => removeBudget(apiIdAfter(request, "budgets"), key), "budget");
