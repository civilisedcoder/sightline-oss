import { listMetrics, saveMetric } from "@/lib/unit-costs/store";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = guarded(async () => ({ metrics: await listMetrics() }), "Unit metrics");

/** POST /api/unit-metrics: { name, unit, source: csv|api|cloudwatch, cloudwatch?, scope: { filters, tagKey?, vtagId? } }. */
export const POST = guarded(async (request, principal) => {
  const m = await saveMetric(await jsonBody(request), principal.email ?? principal.sub);
  await audit({ action: "config.unit-metrics", actor: actorOf(principal), target: m.name, details: { op: "create", id: m.id, source: m.source } });
  return { metric: m };
}, "Unit metrics");
