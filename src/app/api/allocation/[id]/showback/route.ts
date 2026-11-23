import { NextResponse } from "next/server";
import { liveRunner, runShowback } from "@/lib/allocation/service";
import { showbackToCsv } from "@/lib/allocation/showback";
import { parseCostQuery } from "@/lib/cost-data/validate";
import { guarded, HttpError, idAfter, isDemoRequest } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/allocation/<id>/showback?start&end&metric&demo=1&format=json|csv: allocated cost per team. */
export const GET = guarded(async (request) => {
  const params = new URL(request.url).searchParams;
  const format = params.get("format") ?? "json";
  if (format !== "json" && format !== "csv") throw new HttpError(400, "format must be json or csv");
  const q = parseCostQuery(new URLSearchParams([...params].filter(([k]) => ["start", "end", "metric"].includes(k))));
  const id = idAfter(request, "allocation");
  const r = await runShowback(id, q, await liveRunner(isDemoRequest(request)));
  if (format === "csv") {
    return new NextResponse(showbackToCsv(r), {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="sightline-showback-${id}-${q.start}-${q.end}.csv"`, "Cache-Control": "no-store" },
    });
  }
  return r;
}, "Showback");
