import { getPlatformStore } from "@/lib/platform/store";
import { guarded } from "@/lib/platform/route-helpers";
import { cronSecret } from "@/lib/scheduler/cron-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/admin/schedule: whether the cron endpoint is configured, and the last run of each job. */
export const GET = guarded(async () => ({ cronConfigured: Boolean(cronSecret()), status: (await getPlatformStore().getConfig("schedule-status")) ?? {} }), "Schedule status");
