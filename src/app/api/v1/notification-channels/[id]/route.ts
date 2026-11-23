import { notificationChannelById, removeNotificationChannel, writeNotificationChannel } from "@/lib/public-api/data";
import { apiIdAfter, apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/notification-channels/<id> (notifications:read). */
export const GET = apiKeyHandler("notifications:read", (request) => notificationChannelById(apiIdAfter(request, "notification-channels")), "notification channel");

/** PUT /api/v1/notification-channels/<id> (notifications:write): omitted secrets keep stored values. */
export const PUT = apiKeyHandler("notifications:write", async (request, key) => writeNotificationChannel(await apiJsonBody(request), key, apiIdAfter(request, "notification-channels")), "notification channel");

/** DELETE /api/v1/notification-channels/<id> (notifications:write): refused while rules/digest still reference it. */
export const DELETE = apiKeyHandler("notifications:write", (request, key) => removeNotificationChannel(apiIdAfter(request, "notification-channels"), key), "notification channel");
