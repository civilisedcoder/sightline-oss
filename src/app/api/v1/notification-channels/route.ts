import { notificationChannels, writeNotificationChannel } from "@/lib/public-api/data";
import { apiJsonBody, apiKeyHandler } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/notification-channels (notifications:read): public shape only — no URLs or secrets. */
export const GET = apiKeyHandler("notifications:read", () => notificationChannels(), "notification channels");

/** POST /api/v1/notification-channels (notifications:write): secrets accepted write-only, never returned; never sends. */
export const POST = apiKeyHandler("notifications:write", async (request, key) => writeNotificationChannel(await apiJsonBody(request), key), "notification channels", 201);
