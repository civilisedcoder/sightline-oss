#!/usr/bin/env node
// Mint a single-use Sightline cron token (valid 5 minutes) for self-hosted cron:
//   curl -fsS -X POST "$SIGHTLINE_URL/api/cron/run?job=alerts" \
//     -H "x-sightline-cron: $(SIGHTLINE_CRON_SECRET=… node scripts/cron-token.mjs alerts)"
// The secret is read from the environment only; nothing is printed except the token.
import { createHmac, randomBytes } from "node:crypto";

const job = process.argv[2] ?? "all";
if (!["scan", "alerts", "digest", "iac", "pricing", "updates", "all"].includes(job)) {
  console.error("usage: cron-token.mjs scan|alerts|digest|iac|pricing|updates|all");
  process.exit(2);
}
const secret = process.env.SIGHTLINE_CRON_SECRET ?? "";
if (secret.length < 32) {
  console.error("SIGHTLINE_CRON_SECRET must be set (32+ characters)");
  process.exit(2);
}
const ts = Math.floor(Date.now() / 1000);
const nonce = randomBytes(16).toString("hex");
const mac = createHmac("sha256", secret).update(`v1.${ts}.${nonce}.${job}`).digest("hex");
process.stdout.write(`v1.${ts}.${nonce}.${mac}\n`);
