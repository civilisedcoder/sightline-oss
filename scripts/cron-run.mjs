#!/usr/bin/env node
// Trigger one Sightline job through the signed cron endpoint (used by the Helm
// chart's optional pricing CronJob; plain Node, no dependencies):
//   SIGHTLINE_URL=http://sightline:3000 SIGHTLINE_CRON_SECRET=… node scripts/cron-run.mjs pricing
// Mints a single-use token (5 minutes, bound to the job) and POSTs
// /api/cron/run?job=<job>. Prints the JSON result; exits non-zero on failure.
import { createHmac, randomBytes } from "node:crypto";

const JOBS = ["scan", "alerts", "digest", "iac", "pricing", "updates", "all"];
const job = process.argv[2] ?? "pricing";
if (!JOBS.includes(job)) {
  console.error(`usage: cron-run.mjs ${JOBS.join("|")}`);
  process.exit(2);
}
const secret = process.env.SIGHTLINE_CRON_SECRET ?? "";
if (secret.length < 32) {
  console.error("SIGHTLINE_CRON_SECRET must be set (32+ characters)");
  process.exit(2);
}
const base = (process.env.SIGHTLINE_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, "");
const ts = Math.floor(Date.now() / 1000);
const nonce = randomBytes(16).toString("hex");
const mac = createHmac("sha256", secret).update(`v1.${ts}.${nonce}.${job}`).digest("hex");
const res = await fetch(`${base}/api/cron/run?job=${job}`, { method: "POST", headers: { "x-sightline-cron": `v1.${ts}.${nonce}.${mac}` }, signal: AbortSignal.timeout(20 * 60_000) });
const body = await res.text();
console.log(body.slice(0, 4000));
process.exit(res.ok ? 0 : 1);
