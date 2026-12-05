import { getPlatformStore } from "@/lib/platform/store";
import { guarded } from "@/lib/platform/route-helpers";
import { aboutInfo } from "@/lib/updates/about";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/about: running version (package version, git commit, build date),
 * edition and licence (licensee for admins only), whether a newer release is
 * out for this edition (cached weekly check), and the active price version.
 */
export const GET = guarded(async (_r, p) => aboutInfo(getPlatformStore(), { admin: p.role === "admin" }), "About");
