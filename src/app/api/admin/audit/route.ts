import { verifyAuditChain } from "@/lib/platform/audit";
import { getPlatformStore } from "@/lib/platform/store";
import { guarded } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/admin/audit?limit=100&before=<id>&action=auth.: newest first, read-only. */
export const GET = guarded(async (request) => {
  const p = new URL(request.url).searchParams;
  const limit = Math.min(Math.max(Number(p.get("limit")) || 100, 1), 500);
  const before = p.get("before") ?? undefined;
  const action = p.get("action")?.trim();
  const entries = await getPlatformStore().listAudit({ limit, beforeId: before && /^[0-9a-f-]{36}$/.test(before) ? before : undefined });
  // Chain check over this page (contiguous slice).
  const chain = verifyAuditChain(entries);
  return { entries: action ? entries.filter((e) => String(e.action).startsWith(action)) : entries, chain };
}, "Audit log");
