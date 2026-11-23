import { NextResponse } from "next/server";
import { publicBaseUrl } from "@/lib/auth/base-url";
import { audit, clientIp } from "@/lib/platform/audit";
import { CRON_HEADER, CRON_JOBS, checkCronToken, consumeNonce, cronSecret, type CronJob } from "@/lib/scheduler/cron-token";
import { defaultJobDeps, runJob } from "@/lib/scheduler/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/cron/run?job=scan|alerts|digest|all with header
 * x-sightline-cron: <signed token> (see src/lib/scheduler/cron-token.ts).
 * No session or API secret is accepted here, and the token only runs jobs.
 */
export async function POST(request: Request) {
  const job = (new URL(request.url).searchParams.get("job") ?? "all") as CronJob;
  if (!CRON_JOBS.includes(job)) return NextResponse.json({ error: "Unknown job" }, { status: 400 });
  const check = checkCronToken(request.headers.get(CRON_HEADER), job, cronSecret());
  if (!check.ok || !(await consumeNonce(check.nonce))) {
    const reason = check.ok ? "replayed" : check.reason;
    await audit({ action: "cron.rejected", actor: { sub: "scheduler", via: "cron" }, target: job, outcome: "denied", details: { reason }, ip: clientIp(request.headers) });
    if (reason === "no-secret") return NextResponse.json({ error: "Scheduler not configured", detail: "Set SIGHTLINE_CRON_SECRET (at least 32 characters)." }, { status: 503 });
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const result = await runJob(job, defaultJobDeps(publicBaseUrl(request)));
  return NextResponse.json(result, { status: result.ok ? 200 : 207 });
}
