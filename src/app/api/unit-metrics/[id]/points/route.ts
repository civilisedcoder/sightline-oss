import { getMetric, getPoints, putPoints } from "@/lib/unit-costs/store";
import { metricKind, parsePointsCsv, parsePointsJson } from "@/lib/unit-costs/unit-costs";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, idAfter, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 1_000_000;

/** GET: stored daily values { date: value }. */
export const GET = guarded(async (request) => {
  const id = idAfter(request, "unit-metrics");
  if (!(await getMetric(id))) throw new HttpError(404, "Unit metric not found");
  return { points: await getPoints(id) };
}, "Unit metric points");

/**
 * POST /api/unit-metrics/<id>/points?mode=merge|replace
 *  - Content-Type text/csv: "date,value" lines (CSV upload).
 *  - application/json: { points: [{ date, value }] } (API ingestion, e.g. a nightly job with the API secret).
 */
export const POST = guarded(async (request, principal) => {
  const id = idAfter(request, "unit-metrics");
  const m = await getMetric(id);
  if (!m) throw new HttpError(404, "Unit metric not found");
  const mode = new URL(request.url).searchParams.get("mode") ?? "merge";
  if (mode !== "merge" && mode !== "replace") throw new HttpError(400, "mode must be merge or replace");
  const len = Number(request.headers.get("content-length") ?? 0);
  if (len > MAX_BODY) throw new HttpError(413, "Upload is too large (1 MB max)");
  const type = request.headers.get("content-type") ?? "";
  const opts = { allowNegative: metricKind(m) === "revenue" };
  const incoming = type.includes("json") ? parsePointsJson(await jsonBody(request), opts) : parsePointsCsv((await request.text()).slice(0, MAX_BODY + 1), opts);
  const stored = await putPoints(id, incoming, mode);
  await audit({ action: "unit.points", actor: actorOf(principal), target: m.name, details: { id, received: Object.keys(incoming).length, stored, mode, via: type.includes("json") ? "api" : "csv" } });
  return { received: Object.keys(incoming).length, stored };
}, "Unit metric points");

export const DELETE = guarded(async (request, principal) => {
  const id = idAfter(request, "unit-metrics");
  if (!(await getMetric(id))) throw new HttpError(404, "Unit metric not found");
  await putPoints(id, {}, "replace");
  await audit({ action: "unit.points", actor: actorOf(principal), target: id, details: { op: "clear" } });
  return { ok: true };
}, "Unit metric points");
