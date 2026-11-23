import { publicBaseUrl } from "@/lib/auth/base-url";
import { mergeNotificationConfig, publicNotificationView } from "@/lib/notify/channels";
import { loadNotificationConfig } from "@/lib/notify/config";
import { audit } from "@/lib/platform/audit";
import { getPlatformStore } from "@/lib/platform/store";
import { actorOf, guarded, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/admin/notifications: channels (secrets masked), rules, digest, limits. */
export const GET = guarded(async (request) => ({ ...(await publicNotificationView(await loadNotificationConfig())), base: publicBaseUrl(request) }), "Notification config");

/** PUT /api/admin/notifications: replace config; blank secret fields keep stored values. */
export const PUT = guarded(async (request, principal) => {
  const next = await mergeNotificationConfig(await jsonBody(request), await loadNotificationConfig());
  await getPlatformStore().putConfig("notifications", next);
  await audit({ action: "config.notifications", actor: actorOf(principal), details: { channels: next.channels.length, rules: next.rules.length, digest: next.digest.enabled } });
  return publicNotificationView(next);
}, "Notification config");
