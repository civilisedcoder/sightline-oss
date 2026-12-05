/**
 * Next.js server start hook: starts the in-process background jobs (weekly
 * price sync and update check) in the Node.js runtime only. See
 * src/lib/scheduler/background.ts.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startBackgroundJobs } = await import("@/lib/scheduler/background");
  startBackgroundJobs();
}
