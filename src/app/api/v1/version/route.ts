import { apiKeyHandler } from "@/lib/public-api/handler";
import { getPlatformStore } from "@/lib/platform/store";
import { aboutInfo } from "@/lib/updates/about";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/version: running version, commit, build date, edition, licence, update status and active price version. Any valid key. */
export const GET = apiKeyHandler(null, async () => {
  const a = await aboutInfo(getPlatformStore(), { admin: false });
  return {
    version: {
      version: a.build.version,
      commit: a.build.commit ?? null,
      buildDate: a.build.buildDate ?? null,
      edition: a.edition.edition,
      build: a.edition.build,
      licence: a.edition.licence,
      licenceExpiresAt: a.edition.expiresAt ?? null,
      updateAvailable: a.update.updateAvailable,
      latestVersion: a.update.latest?.version ?? null,
      pricing: a.pricing,
    },
  };
}, "version");
