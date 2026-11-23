import { parseFocusCsv, MAX_UPLOAD_BYTES } from "@/lib/custom-providers/focus";
import { applyImport, clearMonth, getProvider, listImports, monthChanges } from "@/lib/custom-providers/store";
import { handled, providerIdOf } from "@/lib/custom-providers/http";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET: the provider's last 50 imports (newest first). */
export const GET = guarded(async (request) => {
  const id = providerIdOf(request);
  if (!(await getProvider(id))) throw new HttpError(404, "Custom provider not found");
  return { imports: await listImports(id) };
}, "Custom provider imports");

/**
 * POST /api/custom-providers/<id>/imports[?dryRun=1][&spread=0]
 * Body: the CSV (text/csv), FOCUS 1.x column names. The whole file is
 * validated first; any error stores nothing (422 with line numbers).
 * dryRun=1 returns the preview (per-month totals and before/after) only.
 * spread=0 books multi-day charges on their start day instead of spreading them.
 */
export const POST = guarded(
  (request, principal) =>
    handled(async () => {
      const id = providerIdOf(request);
      const p = await getProvider(id);
      if (!p) throw new HttpError(404, "Custom provider not found");
      const params = new URL(request.url).searchParams;
      const dryRun = params.get("dryRun") === "1";
      const spread = params.get("spread") !== "0";
      const type = request.headers.get("content-type") ?? "";
      if (type && !/^(text\/csv|text\/plain|application\/octet-stream|application\/vnd\.ms-excel)\b/.test(type)) throw new HttpError(415, "Upload the CSV as text/csv");
      if (Number(request.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES) throw new HttpError(413, `Upload is too large (${MAX_UPLOAD_BYTES / 1_000_000} MB max)`);
      const text = await request.text();
      const parsed = parseFocusCsv(text, p, { spread });
      const { lines: _lines, ...preview } = parsed;
      void _lines;
      if (dryRun) return { dryRun: true, preview, changes: monthChanges(p, parsed.months) };
      const rec = await applyImport(id, parsed, principal.email ?? principal.sub);
      await audit({
        action: "custom.import",
        actor: actorOf(principal),
        target: p.name,
        details: { id, importId: rec.id, outcome: rec.outcome, rows: rec.rows, months: rec.months.join(","), billed: rec.billed, sha256: rec.sha256.slice(0, 16) },
      });
      return { import: rec, preview };
    }),
  "Custom provider import"
);

/** DELETE ?month=YYYY-MM: clear one month of imported data. */
export const DELETE = guarded(
  (request, principal) =>
    handled(async () => {
      const id = providerIdOf(request);
      const month = new URL(request.url).searchParams.get("month") ?? "";
      const ok = await clearMonth(id, month);
      if (!ok) throw new HttpError(404, "No data for that month");
      await audit({ action: "custom.import", actor: actorOf(principal), target: id, details: { op: "clear-month", month } });
      return { ok: true };
    }),
  "Custom provider import"
);
