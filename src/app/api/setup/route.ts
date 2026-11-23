import { getScanStore } from "@/lib/store";
import { setupOverview } from "@/lib/setup/service";
import { setupHandler } from "./_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/setup: per-module enabled/progress and where /setup should send the user (no secrets). */
export const GET = setupHandler(async () => setupOverview(getScanStore()));
