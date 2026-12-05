/**
 * What is running: version (package.json), git commit and build date (baked
 * in at build time: Docker build args SIGHTLINE_BUILD_SHA / SIGHTLINE_BUILD_DATE,
 * or git and the clock for a local `next build`, see next.config.ts), and the
 * edition from the build and the verified licence.
 */
import pkg from "../../package.json";
import { licenceStatus } from "@/lib/licensing/gate";
import { hasEe } from "@/lib/plugins/ee";

export const VERSION: string = pkg.version;

export interface BuildInfo {
  version: string;
  /** Short git SHA, when the build recorded one. */
  commit?: string;
  /** ISO build time, when recorded. */
  buildDate?: string;
}

// Literal process.env reads so next.config's `env` inlines them; undefined under tsx.
const BAKED_SHA = process.env.SIGHTLINE_BAKED_BUILD_SHA;
const BAKED_DATE = process.env.SIGHTLINE_BAKED_BUILD_DATE;

export function buildInfo(env: Readonly<Record<string, string | undefined>> = process.env): BuildInfo {
  // Runtime env (Docker build args → ENV) first, then what next.config baked in at build time.
  const sha = (env.SIGHTLINE_BUILD_SHA || BAKED_SHA)?.trim().toLowerCase();
  const date = (env.SIGHTLINE_BUILD_DATE || BAKED_DATE)?.trim();
  return {
    version: VERSION,
    ...(sha && /^[0-9a-f]{7,40}$/.test(sha) ? { commit: sha.slice(0, 12) } : {}),
    ...(date && !Number.isNaN(Date.parse(date)) && date.length <= 40 ? { buildDate: new Date(date).toISOString() } : {}),
  };
}

export type Edition = "community" | "enterprise";

export interface EditionInfo {
  /** Which code this build contains (ee/ present or not). */
  build: Edition;
  /** What is in effect: enterprise only with a valid licence. */
  edition: Edition;
  /** e.g. "Community (AGPL-3.0)" or "Enterprise". */
  label: string;
  licence: string;
  licenceState: "none" | "valid" | "invalid" | "expired" | "not-yet-valid";
  licensee?: string;
  tier?: string;
  expiresAt?: string;
  /** Licensed AWS accounts (the licence's seat limit), when set. */
  maxAccounts?: number;
  enabledFeatures: number;
}

export async function editionInfo(): Promise<EditionInfo> {
  const build: Edition = (await hasEe()) ? "enterprise" : "community";
  const l = await licenceStatus();
  const valid = l.state === "valid";
  const edition: Edition = valid ? "enterprise" : "community";
  const label = valid ? "Enterprise" : build === "enterprise" ? "Enterprise build, unlicensed (Community features)" : "Community (AGPL-3.0)";
  return {
    build,
    edition,
    label,
    licence: valid ? "Sightline Enterprise licence" : "AGPL-3.0-only",
    licenceState: l.state,
    ...(l.licensee && l.state !== "invalid" ? { licensee: l.licensee } : {}),
    ...(l.tier ? { tier: l.tier } : {}),
    ...(l.expiresAt ? { expiresAt: l.expiresAt } : {}),
    ...(l.maxAccounts ? { maxAccounts: l.maxAccounts } : {}),
    enabledFeatures: l.features.length,
  };
}
