/** The About payload: version, edition / licence, update status and active prices. */
import type { PlatformStore } from "@/lib/platform/store";
import { pricingStamp } from "@/lib/pricing/active";
import { refreshActivePriceBook } from "@/lib/pricing/store";
import { buildInfo, editionInfo } from "@/lib/version";
import { ENTERPRISE_IMAGE, OSS_CHART, OSS_IMAGE, OSS_REPO, loadUpdateState, updateConfig, updateStatus } from "./check";

export async function aboutInfo(store: PlatformStore, opts: { admin: boolean }) {
  await refreshActivePriceBook(store);
  const edition = await editionInfo();
  const cfg = updateConfig(edition.build);
  const u = updateStatus(cfg, await loadUpdateState(store));
  return {
    build: buildInfo(),
    edition: opts.admin ? edition : { ...edition, licensee: undefined },
    update: {
      enabled: u.enabled,
      channel: u.channel,
      current: u.current,
      updateAvailable: u.updateAvailable,
      latest: u.latest ?? null,
      checkedAt: u.checkedAt ?? null,
      /** Where this edition's images come from (OSS: public GHCR + GitHub releases; Enterprise: its own registry). */
      image: u.latest?.image ?? (u.channel === "enterprise" ? ENTERPRISE_IMAGE : OSS_IMAGE),
      helmChart: u.latest?.helmChart ?? OSS_CHART,
      releasesUrl: u.channel === "enterprise" ? null : `https://github.com/${OSS_REPO}/releases`,
      // Source URL and errors are for admins only.
      ...(opts.admin ? { source: u.url, error: u.error ?? null, placeholder: u.placeholder } : {}),
    },
    pricing: pricingStamp(),
  };
}
