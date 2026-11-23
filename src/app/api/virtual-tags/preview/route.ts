import { liveRunner, previewVirtualTag } from "@/lib/allocation/service";
import { parseCostQuery } from "@/lib/cost-data/validate";
import { guarded, isDemoRequest, jsonBody } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/virtual-tags/preview?start&end&metric&demo=1 with a draft tag as
 * the body: cost per value and per rule, without saving. Read-only.
 */
export const POST = guarded(async (request) => {
  const params = new URL(request.url).searchParams;
  const q = parseCostQuery(new URLSearchParams([...params].filter(([k]) => ["start", "end", "metric"].includes(k))));
  return previewVirtualTag(await jsonBody(request), q, await liveRunner(isDemoRequest(request)));
}, "Virtual tag preview");
