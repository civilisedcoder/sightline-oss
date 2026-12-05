/**
 * Pricing sync settings from the environment (docs/pricing-data.md).
 *
 *   SIGHTLINE_PRICING_SYNC            on (default) | external | off
 *       on: the app syncs weekly by itself (and on demand);
 *       external: only the CLI, the signed cron endpoint or "Sync now";
 *       off: never fetch prices (air-gapped); bundled prices only.
 *   SIGHTLINE_PRICING_SYNC_CRON       5-field cron in UTC (e.g. "17 3 * * 0"); overrides the interval
 *   SIGHTLINE_PRICING_SYNC_INTERVAL_HOURS   default 168 (weekly)
 *   SIGHTLINE_PRICING_REGIONS         regions to sync (default: bundled regions + AWS_REGION + SIGHTLINE_REGIONS)
 *   SIGHTLINE_PRICING_BEDROCK_REGIONS Bedrock regions (default: us-east-1, us-west-2, eu-west-1 + the above)
 *   SIGHTLINE_PRICING_AWS_BASE_URL    AWS Price List base or a mirror (default https://pricing.us-east-1.amazonaws.com)
 *   SIGHTLINE_PRICING_FEED_URL        signed Sightline price feed, or "off"
 *   SIGHTLINE_PRICING_MAX_CHANGED_PCT / _CHANGE_THRESHOLD_PCT / _MAX_MISSING_PCT   guard limits
 */
import { REGION_RE } from "./aws-offers";
import { bundledRegions } from "./bundled";
import { DEFAULT_FEED_URL } from "./feed";
import { DEFAULT_GUARDS, type GuardConfig } from "./guards";
import { parseCron, type Cron } from "./cron";

export const AWS_PRICING_BASE = "https://pricing.us-east-1.amazonaws.com";
export const DEFAULT_BEDROCK_REGIONS = ["us-east-1", "us-west-2", "eu-west-1"];
export type SyncMode = "on" | "external" | "off";

export interface PricingConfig {
  mode: SyncMode;
  cron?: Cron;
  cronExpr?: string;
  intervalHours: number;
  regions: string[];
  bedrockRegions: string[];
  awsBaseUrl: string;
  feedUrl: string | null;
  guards: GuardConfig;
  /** Problems with the settings (shown on the Pricing data page). */
  warnings: string[];
}

type Env = Readonly<Record<string, string | undefined>>;

const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** http only for loopback mirrors (tests, local caches); everything else must be https. */
export function safeBaseUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.username || u.password || u.search || u.hash) return null;
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) return null;
    return u.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function pct(v: string | undefined, dflt: number, warnings: string[], name: string): number {
  if (v === undefined || v === "") return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 100) {
    warnings.push(`${name} must be 1-100; using ${dflt}`);
    return dflt;
  }
  return n;
}

export function pricingConfig(env: Env = process.env): PricingConfig {
  const warnings: string[] = [];
  const m = (env.SIGHTLINE_PRICING_SYNC ?? "on").trim().toLowerCase();
  const mode: SyncMode = m === "off" || m === "false" || m === "0" ? "off" : m === "external" ? "external" : "on";
  if (!["on", "off", "external", "true", "false", "0", "1", ""].includes(m)) warnings.push(`SIGHTLINE_PRICING_SYNC="${m}" is not on/external/off; using on`);

  let cron: Cron | undefined;
  const cronExpr = env.SIGHTLINE_PRICING_SYNC_CRON?.trim() || undefined;
  if (cronExpr) {
    cron = parseCron(cronExpr) ?? undefined;
    if (!cron) warnings.push(`SIGHTLINE_PRICING_SYNC_CRON "${cronExpr}" is not a valid 5-field cron; using the weekly interval`);
  }
  let intervalHours = 168;
  if (env.SIGHTLINE_PRICING_SYNC_INTERVAL_HOURS) {
    const n = Number(env.SIGHTLINE_PRICING_SYNC_INTERVAL_HOURS);
    if (Number.isFinite(n) && n >= 1 && n <= 24 * 90) intervalHours = n;
    else warnings.push("SIGHTLINE_PRICING_SYNC_INTERVAL_HOURS must be 1-2160; using 168");
  }

  const pick = (raw: string[]) => {
    const ok = [...new Set(raw)].filter((r) => REGION_RE.test(r));
    const bad = raw.filter((r) => !REGION_RE.test(r));
    if (bad.length) warnings.push(`ignored invalid region(s): ${bad.slice(0, 3).join(", ")}`);
    return ok.slice(0, 20).sort();
  };
  const explicit = list(env.SIGHTLINE_PRICING_REGIONS);
  const regions = pick(explicit.length ? explicit : [...bundledRegions(), ...list(env.AWS_REGION), ...list(env.SIGHTLINE_REGIONS)]);
  const bExplicit = list(env.SIGHTLINE_PRICING_BEDROCK_REGIONS);
  const bedrockRegions = pick(bExplicit.length ? bExplicit : [...DEFAULT_BEDROCK_REGIONS, ...regions]);

  const base = safeBaseUrl(env.SIGHTLINE_PRICING_AWS_BASE_URL?.trim() || AWS_PRICING_BASE);
  if (!base) warnings.push("SIGHTLINE_PRICING_AWS_BASE_URL must be an https URL (http only for localhost); using the AWS endpoint");
  const feedRaw = env.SIGHTLINE_PRICING_FEED_URL?.trim();
  let feedUrl: string | null = DEFAULT_FEED_URL;
  if (feedRaw && ["off", "false", "0", "none"].includes(feedRaw.toLowerCase())) feedUrl = null;
  else if (feedRaw) {
    feedUrl = safeBaseUrl(feedRaw);
    if (!feedUrl) {
      warnings.push("SIGHTLINE_PRICING_FEED_URL must be an https URL; using the default feed");
      feedUrl = DEFAULT_FEED_URL;
    }
  }
  return {
    mode,
    cron,
    cronExpr: cron ? cronExpr : undefined,
    intervalHours,
    regions,
    bedrockRegions,
    awsBaseUrl: base ?? AWS_PRICING_BASE,
    feedUrl,
    guards: {
      maxChangedPct: pct(env.SIGHTLINE_PRICING_MAX_CHANGED_PCT, DEFAULT_GUARDS.maxChangedPct, warnings, "SIGHTLINE_PRICING_MAX_CHANGED_PCT"),
      changeThresholdPct: pct(env.SIGHTLINE_PRICING_CHANGE_THRESHOLD_PCT, DEFAULT_GUARDS.changeThresholdPct, warnings, "SIGHTLINE_PRICING_CHANGE_THRESHOLD_PCT"),
      maxMissingPct: pct(env.SIGHTLINE_PRICING_MAX_MISSING_PCT, DEFAULT_GUARDS.maxMissingPct, warnings, "SIGHTLINE_PRICING_MAX_MISSING_PCT"),
    },
    warnings,
  };
}
