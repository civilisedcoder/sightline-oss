/**
 * npm run pricing:sync [-- --json]
 *
 * Run one price sync now, in this process, against the configured store
 * (DATABASE_URL, else .data/platform). Same code, lease and guards as the
 * in-app weekly job. For Kubernetes, the Helm chart's optional CronJob calls
 * the app's signed cron endpoint instead (scripts/cron-run.mjs pricing), so
 * the image needs no dev tooling.
 */
import { getPlatformStore } from "@/lib/platform/store";
import { pricingConfig } from "@/lib/pricing/config";
import { runPricingSync } from "@/lib/pricing/sync";

async function main() {
  const json = process.argv.includes("--json");
  const config = pricingConfig();
  if (config.mode === "off") {
    console.error("SIGHTLINE_PRICING_SYNC=off: price sync is disabled (bundled prices only).");
    process.exit(2);
  }
  for (const w of config.warnings) console.error(`warning: ${w}`);
  const run = await runPricingSync({ store: getPlatformStore(), config, trigger: "cli", actor: "cli" });
  if (json) console.log(JSON.stringify(run, null, 2));
  else {
    console.log(`status ${run.status} in ${(run.durationMs / 1000).toFixed(1)}s, ${(run.bytes / 1e6).toFixed(1)} MB downloaded, ${run.skus} prices`);
    console.log(`active version: ${run.activeVersion ?? "bundled"}${run.activated ? " (new)" : ""}; ${run.changes.changed} changed, ${run.changes.added} added`);
    for (const s of run.sources) console.log(`  ${s.id.padEnd(15)} ${(s.region ?? "-").padEnd(12)} ${s.status.padEnd(9)} ${String(s.skus).padStart(5)} SKUs ${((s.bytes ?? 0) / 1e6).toFixed(1).padStart(6)} MB ${s.durationMs ?? 0}ms${s.error ? `  ${s.error}` : ""}`);
    for (const r of run.rejected) console.log(`  rejected ${r.source}: ${r.reasons.join("; ")}`);
    for (const c of run.changes.sample.slice(0, 10)) console.log(`  ${c.key}: ${c.from} -> ${c.to}`);
  }
  process.exit(run.status === "failed" ? 1 : 0);
}

void main();
