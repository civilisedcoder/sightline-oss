import { resolveQueryVtag } from "@/lib/allocation/store";
import { liveRunner } from "@/lib/allocation/service";
import { parseCostQuery } from "@/lib/cost-data/validate";
import { demoUnitPoints } from "@/lib/unit-costs/demo";
import { getMetric, getPoints } from "@/lib/unit-costs/store";
import { computeUnitCosts } from "@/lib/unit-costs/unit-costs";
import { guarded, HttpError, isDemoRequest } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/unit-costs?metric=<id>&start&end&costMetric&demo=1: cost per unit (daily, weekly, monthly). */
export const GET = guarded(async (request) => {
  const params = new URL(request.url).searchParams;
  const id = params.get("metric") ?? "";
  const m = await getMetric(id);
  if (!m) throw new HttpError(404, "Unit metric not found");
  const base = parseCostQuery(new URLSearchParams([...params].filter(([k]) => k === "start" || k === "end").concat(params.get("costMetric") ? [["metric", params.get("costMetric")!]] : [])));
  const demo = isDemoRequest(request);
  const q = await resolveQueryVtag({ ...base, groupBy: "service", groupBy2: undefined, filters: m.scope.filters, tagKey: m.scope.tagKey, vtagId: m.scope.vtagId, limit: 100_000 });
  const res = await (await liveRunner(demo))(q);
  const stored = await getPoints(id);
  const demoPoints = demo && !Object.keys(stored).length;
  const points = demoPoints ? demoUnitPoints(res.dates) : stored;
  return { metric: m, source: res.source, warnings: res.warnings, demoPoints, ...computeUnitCosts(m, res.dates, res.rows, points, res.currency) };
}, "Unit costs");
