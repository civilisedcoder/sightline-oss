import { awsCostCredentials } from "@/lib/cost-data/service";
import { parseCostQuery } from "@/lib/cost-data/validate";
import type { AwsSetupState } from "@/lib/setup/state";
import { getScanStore } from "@/lib/store";
import { MetricImportError } from "@/lib/unit-costs/import-error";
import { getMetric } from "@/lib/unit-costs/store";
import { syncMetric } from "@/lib/unit-costs/sync";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, idAfter } from "@/lib/platform/route-helpers";
import { isFeatureEnabled } from "@/lib/licensing/gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/unit-metrics/<id>/sync?start&end: pull daily values from the
 * metric's source: CloudWatch (GetMetricData, read-only, in the Sightline
 * role), a Datadog metrics query or Metronome (read-only, through the
 * metric's business metric connection). Merges into the stored values.
 */
export const POST = guarded(async (request, principal) => {
  const id = idAfter(request, "unit-metrics");
  const m = await getMetric(id);
  if (!m) throw new HttpError(404, "Unit metric not found");
  if (m.source === "csv" || m.source === "api") throw new HttpError(400, "This metric's values come from CSV or the API; upload CSV or use the API");
  // Datadog-metrics and Metronome imports are enterprise (SaaS connectors); CloudWatch is core.
  if (m.source !== "cloudwatch" && !(await isFeatureEnabled("saas-connectors"))) throw new HttpError(402, "Datadog and Metronome metric imports need a Sightline Enterprise licence");
  const params = new URL(request.url).searchParams;
  const q = parseCostQuery(new URLSearchParams([...params].filter(([k]) => k === "start" || k === "end")));
  let r;
  try {
    if (m.source === "cloudwatch") {
      const state = (await getScanStore().getSetupState("aws")) as AwsSetupState | undefined;
      r = await syncMetric(m, q, { cloudwatch: { credentials: await awsCostCredentials(state) } });
    } else {
      r = await syncMetric(m, q);
    }
  } catch (err) {
    if (err instanceof MetricImportError) throw new HttpError(err.status, err.message);
    if (m.source !== "cloudwatch" || !(err instanceof Error) || (err as { configError?: boolean }).configError) throw err;
    throw new HttpError(502, err.name === "AccessDeniedException" ? "CloudWatch access was denied: the Sightline role needs cloudwatch:GetMetricData" : `CloudWatch read failed (${err.name})`);
  }
  await audit({ action: "unit.points", actor: actorOf(principal), target: m.name, details: { id, received: r.received, stored: r.stored, via: m.source } });
  return r;
}, "Metric sync");
