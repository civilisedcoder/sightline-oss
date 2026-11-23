import { loadNotificationConfig } from "@/lib/notify/config";
import { guarded } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/notifications/channels: id, name and kind only (for report schedules). No URLs or secrets. */
export const GET = guarded(async () => ({
  channels: (await loadNotificationConfig()).channels.filter((c) => c.enabled).map((c) => ({ id: c.id, name: c.name, kind: c.kind })),
}), "Channels");
