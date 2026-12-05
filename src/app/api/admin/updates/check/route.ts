import { getPlatformStore } from "@/lib/platform/store";
import { guarded } from "@/lib/platform/route-helpers";
import { runUpdateCheck, updateConfig } from "@/lib/updates/check";
import { aboutInfo } from "@/lib/updates/about";
import { editionInfo } from "@/lib/version";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/admin/updates/check: check for a newer release now (admin). A plain GET to the release source; nothing about this install is sent. */
export const POST = guarded(async (_r, p) => {
  const store = getPlatformStore();
  await runUpdateCheck({ store, config: updateConfig((await editionInfo()).build), actor: p.sub });
  return aboutInfo(store, { admin: true });
}, "Update check");
