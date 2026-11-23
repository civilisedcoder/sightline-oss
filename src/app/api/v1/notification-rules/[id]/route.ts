import { notificationRuleById, removeNotificationRule, writeNotificationRule } from "@/lib/public-api/data";
import { apiIdAfter, apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/notification-rules/<id> (notifications:read). */
export const GET = apiKeyHandler("notifications:read", (request) => notificationRuleById(apiIdAfter(request, "notification-rules")), "notification rule");

/** PUT /api/v1/notification-rules/<id> (notifications:write). */
export const PUT = apiKeyHandler("notifications:write", async (request, key) => writeNotificationRule(await apiJsonBody(request), key, apiIdAfter(request, "notification-rules")), "notification rule");

/** DELETE /api/v1/notification-rules/<id> (notifications:write). */
export const DELETE = apiKeyHandler("notifications:write", (request, key) => removeNotificationRule(apiIdAfter(request, "notification-rules"), key), "notification rule");
