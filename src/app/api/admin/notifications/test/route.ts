import { publicBaseUrl } from "@/lib/auth/base-url";
import { loadNotificationConfig } from "@/lib/notify/config";
import { testEvent } from "@/lib/notify/events";
import { deliver } from "@/lib/notify/send";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const recent = new Map<string, number[]>();

/** POST /api/admin/notifications/test { channelId }: send a test message (max 5/min per channel). */
export const POST = guarded(async (request, principal) => {
  const { channelId } = ((await jsonBody(request)) ?? {}) as { channelId?: string };
  const cfg = await loadNotificationConfig();
  const ch = cfg.channels.find((c) => c.id === channelId);
  if (!ch) throw new HttpError(404, "Channel not found (save it first)");
  const now = Date.now();
  const hits = (recent.get(ch.id) ?? []).filter((t) => now - t < 60_000);
  if (hits.length >= 5) throw new HttpError(429, "Too many test sends; wait a minute");
  recent.set(ch.id, [...hits, now]);
  try {
    await deliver(ch, testEvent(publicBaseUrl(request), ch.name), { fetch });
    await audit({ action: "notify.test", actor: actorOf(principal), target: ch.name, details: { kind: ch.kind } });
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 160) : "Delivery failed";
    await audit({ action: "notify.test", actor: actorOf(principal), target: ch.name, outcome: "error", details: { kind: ch.kind, error: msg } });
    throw new HttpError(502, msg);
  }
}, "Test notification");
