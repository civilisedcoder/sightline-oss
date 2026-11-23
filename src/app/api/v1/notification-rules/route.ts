import { notificationRules, writeNotificationRule } from "@/lib/public-api/data";
import { apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/notification-rules (notifications:read). */
export const GET = apiKeyHandler("notifications:read", () => notificationRules(), "notification rules");

/** POST /api/v1/notification-rules (notifications:write). */
export const POST = apiKeyHandler("notifications:write", async (request, key) => writeNotificationRule(await apiJsonBody(request), key), "notification rules", 201);
