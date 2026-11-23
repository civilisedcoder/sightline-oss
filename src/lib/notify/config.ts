import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { DEFAULT_NOTIFICATIONS, type NotificationConfig } from "./types";

export async function loadNotificationConfig(store: PlatformStore = getPlatformStore()): Promise<NotificationConfig> {
  const c = await store.getConfig<NotificationConfig>("notifications");
  return { ...DEFAULT_NOTIFICATIONS, ...c, digest: { ...DEFAULT_NOTIFICATIONS.digest, ...c?.digest } };
}
