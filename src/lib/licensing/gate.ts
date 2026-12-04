/**
 * Runtime enterprise-feature gate. The licence key comes from
 * SIGHTLINE_LICENSE_KEY (the key itself) or SIGHTLINE_LICENSE_FILE (a path to
 * it). Without a valid key every enterprise feature is off and core runs as
 * normal. Results are cached per key value for a minute so expiry is noticed
 * without restarting.
 */
import { readFileSync } from "fs";
import { EE_CATALOG, type EeFeature } from "./features";
import { verifyLicence, type LicenceStatus } from "./licence";

const TTL_MS = 60_000;
let cached: { token: string; at: number; status: Promise<LicenceStatus> } | null = null;
/** In-process test hook only (not reachable from env, files or HTTP). */
let testOverride: LicenceStatus | null = null;

function licenceToken(env: Readonly<Record<string, string | undefined>>): string {
  const inline = env.SIGHTLINE_LICENSE_KEY?.trim();
  if (inline) return inline;
  const file = env.SIGHTLINE_LICENSE_FILE?.trim();
  if (!file) return "";
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

export async function licenceStatus(env: Readonly<Record<string, string | undefined>> = process.env, now = Date.now()): Promise<LicenceStatus> {
  if (testOverride) return testOverride;
  const token = licenceToken(env);
  if (cached && cached.token === token && now - cached.at < TTL_MS) return cached.status;
  const status = verifyLicence(token);
  cached = { token, at: now, status };
  const s = await status;
  if (token && s.state !== "valid") console.warn(`[sightline] licence key ${s.state}${s.reason ? ` (${s.reason})` : ""}: enterprise features are off`);
  return s;
}

/** For tests: forget the cached licence. */
export function resetLicenceCache(): void {
  cached = null;
}

/** For tests: act as if licensed for exactly these features (null restores the real check). */
export function setLicensedFeaturesForTests(features: readonly EeFeature[] | null): void {
  testOverride = features ? { state: "valid", features: [...features], licensee: "test" } : null;
}

export async function isFeatureEnabled(feature: EeFeature, env: Readonly<Record<string, string | undefined>> = process.env): Promise<boolean> {
  return (await licenceStatus(env)).features.includes(feature);
}

export async function enabledFeatures(env: Readonly<Record<string, string | undefined>> = process.env): Promise<ReadonlySet<EeFeature>> {
  return new Set((await licenceStatus(env)).features);
}

/** JSON body for a request to a feature this deployment isn't licensed for (HTTP 402). */
export function featureNotLicensedBody(feature: EeFeature) {
  return {
    error: "Enterprise feature",
    feature,
    detail: `${EE_CATALOG[feature].name} needs a Sightline Enterprise licence. Set SIGHTLINE_LICENSE_KEY, or see LICENSING.md.`,
  };
}
