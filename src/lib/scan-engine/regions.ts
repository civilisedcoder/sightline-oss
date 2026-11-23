/**
 * Region selection for multi-region scans (read-only).
 *
 * Precedence:
 *   1. explicit request list (`regions` in the API body / RunScanOptions)
 *   2. legacy single `region` option
 *   3. SIGHTLINE_REGIONS env (comma separated)
 *   4. discovery via ec2:DescribeRegions (enabled regions only)
 *   5. home region (when discovery fails, with a warning on the ScanRun)
 *
 * The literal value "all" (request or env) forces discovery.
 */

import { EC2Client, DescribeRegionsCommand } from "@aws-sdk/client-ec2";
import { clientOpts } from "./aws-client";
import type { AwsCredentialProvider, RegionSource } from "./types";
import { awsConfig } from "@/lib/aws/endpoint";

/** Regions shown in fixture / demo mode when no explicit list is given. */
export const FIXTURE_REGIONS = ["eu-west-1", "us-east-1", "eu-central-1"] as const;

export const DEFAULT_REGION_CONCURRENCY = 4;
export const MAX_REGION_CONCURRENCY = 10;

/** Opt-in states that mean the account can use the region. */
const ENABLED_OPT_IN = new Set(["opt-in-not-required", "opted-in"]);

/** e.g. us-east-1, eu-central-2, ap-southeast-5, us-gov-west-1, il-central-1 */
const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;

export function isValidRegionName(region: string): boolean {
  return REGION_RE.test(region);
}

export type RegionInput = string | string[] | undefined | null;

/**
 * Normalise a region list from an array or comma-separated string.
 * Returns `"all"` when discovery is requested, `undefined` when empty.
 * Throws on invalid region names so typos never silently shrink coverage.
 */
export function parseRegionList(input: RegionInput): string[] | "all" | undefined {
  if (input === undefined || input === null) return undefined;
  const parts = (Array.isArray(input) ? input : input.split(","))
    .map((r) => String(r).trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return undefined;
  if (parts.includes("all")) return "all";
  const invalid = parts.filter((r) => !isValidRegionName(r));
  if (invalid.length > 0) {
    throw new InvalidRegionError(invalid);
  }
  return [...new Set(parts)];
}

export class InvalidRegionError extends Error {
  constructor(public readonly regions: string[]) {
    super(`Invalid AWS region name(s): ${regions.join(", ")}`);
    this.name = "InvalidRegionError";
  }
}

export function regionConcurrency(input?: number): number {
  const raw =
    input ??
    (process.env.SIGHTLINE_REGION_CONCURRENCY
      ? Number.parseInt(process.env.SIGHTLINE_REGION_CONCURRENCY, 10)
      : DEFAULT_REGION_CONCURRENCY);
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_REGION_CONCURRENCY;
  return Math.min(Math.floor(raw), MAX_REGION_CONCURRENCY);
}

type Ec2Like = Pick<EC2Client, "send">;

/**
 * List regions enabled for this account (read-only ec2:DescribeRegions).
 * AllRegions=false already excludes not-opted-in regions; the OptInStatus
 * filter is belt-and-braces. Sorted for deterministic output.
 */
export async function discoverEnabledRegions(
  homeRegion: string,
  credentials?: AwsCredentialProvider,
  ec2: Ec2Like = new EC2Client(awsConfig(clientOpts(homeRegion, credentials)))
): Promise<string[]> {
  const res = await ec2.send(new DescribeRegionsCommand({ AllRegions: false }));
  const regions = (res.Regions ?? [])
    .filter((r) => !r.OptInStatus || ENABLED_OPT_IN.has(r.OptInStatus))
    .map((r) => r.RegionName)
    .filter((r): r is string => typeof r === "string" && r.length > 0);
  return [...new Set(regions)].sort();
}

export interface ResolvedRegions {
  regions: string[];
  source: RegionSource;
  warning?: string;
}

/** Explicit (non-discovery) selection, or undefined when discovery is needed. */
export function explicitRegionSelection(opts: {
  regions?: RegionInput;
  region?: string;
  env?: string;
}): { regions: string[]; source: RegionSource } | "discover" {
  const fromRequest = parseRegionList(opts.regions);
  if (fromRequest === "all") return "discover";
  if (fromRequest) return { regions: fromRequest, source: "request" };

  if (opts.region?.trim()) {
    const single = parseRegionList(opts.region);
    if (single === "all") return "discover";
    if (single) return { regions: single, source: "request" };
  }

  const fromEnv = parseRegionList(opts.env);
  if (fromEnv === "all") return "discover";
  if (fromEnv) return { regions: fromEnv, source: "env" };

  return "discover";
}

/** Full live resolution: explicit list, else DescribeRegions, else home region. */
export async function resolveScanRegions(opts: {
  regions?: RegionInput;
  region?: string;
  env?: string;
  homeRegion: string;
  credentials?: AwsCredentialProvider;
  discover?: (homeRegion: string, credentials?: AwsCredentialProvider) => Promise<string[]>;
}): Promise<ResolvedRegions> {
  const explicit = explicitRegionSelection(opts);
  if (explicit !== "discover") return explicit;

  const discover = opts.discover ?? ((h, c) => discoverEnabledRegions(h, c));
  try {
    const found = await discover(opts.homeRegion, opts.credentials);
    if (found.length > 0) return { regions: found, source: "discovered" };
    return {
      regions: [opts.homeRegion],
      source: "home-region-fallback",
      warning: "ec2:DescribeRegions returned no enabled regions; scanned the home region only.",
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      regions: [opts.homeRegion],
      source: "home-region-fallback",
      warning: `Region discovery failed (ec2:DescribeRegions: ${message}); scanned the home region ${opts.homeRegion} only. Grant ec2:DescribeRegions or set SIGHTLINE_REGIONS / request "regions".`,
    };
  }
}

/** Fixture/demo selection: explicit list if given, else FIXTURE_REGIONS. */
export function fixtureRegionSelection(opts: {
  regions?: RegionInput;
  region?: string;
  env?: string;
}): { regions: string[]; source: RegionSource } {
  const explicit = explicitRegionSelection(opts);
  if (explicit === "discover") {
    return { regions: [...FIXTURE_REGIONS], source: "fixture" };
  }
  return explicit;
}
