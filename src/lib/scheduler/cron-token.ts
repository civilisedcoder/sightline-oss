/**
 * Signed cron tokens for POST /api/cron/run (self-hosted cron, or the
 * in-account EventBridge Scheduler → Lambda in deploy/in-account/scheduler).
 *
 *   x-sightline-cron: v1.<unix-seconds>.<nonce>.<hex HMAC-SHA256(SIGHTLINE_CRON_SECRET, "v1.<ts>.<nonce>.<job>")>
 *
 * Valid for ±5 minutes, single use (nonces remembered for 10 minutes), and
 * bound to the job, so a captured token can't be replayed or repurposed.
 * SIGHTLINE_CRON_SECRET is separate from the API secret and grants nothing else.
 */
import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";

export const CRON_JOBS = ["scan", "alerts", "digest", "iac", "pricing", "updates", "all"] as const;
export type CronJob = (typeof CRON_JOBS)[number];
export const CRON_HEADER = "x-sightline-cron";
const SKEW_S = 300;

export function cronSecret(): string | undefined {
  const s = process.env.SIGHTLINE_CRON_SECRET?.trim();
  return s && s.length >= 32 ? s : undefined;
}

export function signCronToken(secret: string, job: CronJob, nowS = Math.floor(Date.now() / 1000), nonce = randomBytes(16).toString("hex")): string {
  const mac = createHmac("sha256", secret).update(`v1.${nowS}.${nonce}.${job}`).digest("hex");
  return `v1.${nowS}.${nonce}.${mac}`;
}

export type CronCheck = { ok: true; nonce: string } | { ok: false; reason: "no-secret" | "malformed" | "expired" | "bad-signature" | "replayed" };

export function checkCronToken(token: string | null, job: CronJob, secret: string | undefined, nowS = Math.floor(Date.now() / 1000)): CronCheck {
  if (!secret) return { ok: false, reason: "no-secret" };
  const m = /^v1\.(\d{9,11})\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(token ?? "");
  if (!m) return { ok: false, reason: "malformed" };
  const ts = Number(m[1]);
  if (Math.abs(nowS - ts) > SKEW_S) return { ok: false, reason: "expired" };
  const want = Buffer.from(createHmac("sha256", secret).update(`v1.${ts}.${m[2]}.${job}`).digest("hex"));
  const got = Buffer.from(m[3]!);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: "bad-signature" };
  return { ok: true, nonce: m[2]! };
}

/** Record a nonce; false if it was already used (replay). */
export async function consumeNonce(nonce: string, store: PlatformStore = getPlatformStore(), nowMs = Date.now()): Promise<boolean> {
  const seen = (await store.getConfig<Record<string, number>>("cron-nonces")) ?? {};
  for (const [k, exp] of Object.entries(seen)) if (exp < nowMs) delete seen[k];
  if (seen[nonce]) return false;
  seen[nonce] = nowMs + 2 * SKEW_S * 1000;
  await store.putConfig("cron-nonces", seen);
  return true;
}
