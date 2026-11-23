import { overlayScan } from "@/lib/plugins/hooks";
import { NextResponse } from "next/server";
import { llmGuideScanOptions } from "@/lib/setup/service";
import { getScanStore } from "@/lib/store";
import { authorizeRequest } from "@/lib/auth";
import { executeAndStoreScan } from "@/lib/store/scan-service";
import { ScanInProgressError } from "@/lib/store/scan-lock";
import {
  InvalidAccountError,
  InvalidRegionError,
  type CredentialMode,
  type ScanScope,
} from "@/lib/scan-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ScanBody {
  /** Regions to scan: ["eu-west-1","us-east-1"], "eu-west-1,us-east-1" or "all". */
  regions?: string[] | string;
  /** Legacy single region (scanned alone; also the home region). */
  region?: string;
  /** Max regions in parallel (1–10). */
  concurrency?: number;
  roleArn?: string;
  externalId?: string;
  connectionId?: string;
  accountLabel?: string;
  credentialMode?: CredentialMode;
  forceFixtures?: boolean;
  /** "organization" scans member accounts of an AWS Organization (default: connection kind). */
  scope?: ScanScope;
  /** Org scans: explicit account ids (array or comma list). */
  accounts?: string[] | string;
  includeAccounts?: string[] | string;
  excludeAccounts?: string[] | string;
  /** Org scans: OU / root ids (nested OUs included). */
  ouIds?: string[] | string;
  /** Org scans: role assumed in each member account (default SightlineReadOnly). */
  memberRoleName?: string;
  /** Org scans: accounts in parallel (1–10). */
  accountConcurrency?: number;
  /** "aws" = AWS checks only; "llm" = AI spend only (no AWS checks). Default: both. */
  module?: string;
}

function parseModule(raw: unknown): "aws" | "llm" | "all" | null {
  if (raw === undefined || raw === null || raw === "" || raw === "all") return "all";
  return raw === "aws" || raw === "llm" ? raw : null;
}

function parseScope(raw: unknown): ScanScope | undefined {
  return raw === "organization" || raw === "account" ? raw : undefined;
}

async function handleScan(body: ScanBody = {}) {
  const scanModule = parseModule(body.module);
  if (!scanModule) {
    return NextResponse.json(
      { error: "Invalid module", detail: "module must be aws, llm or all" },
      { status: 400 }
    );
  }
  // LLM-only scans use the LLM guide's own Bedrock role when one is verified
  // (never the AWS module's connection unless the user chose to reuse it).
  const llmDefaults =
    scanModule === "llm" && !body.roleArn && !body.connectionId && !body.forceFixtures
      ? await llmGuideScanOptions(getScanStore()).catch(() => undefined)
      : undefined;
  try {
    if (llmDefaults) return NextResponse.json(await executeAndStoreScan(llmDefaults));
    const result = await executeAndStoreScan({
      regions: body.regions,
      region: body.region,
      concurrency:
        typeof body.concurrency === "number" ? body.concurrency : undefined,
      roleArn: body.roleArn,
      externalId: body.externalId,
      connectionId: body.connectionId,
      accountLabel: body.accountLabel,
      credentialMode: body.credentialMode,
      forceFixtures: body.forceFixtures,
      scope: parseScope(body.scope),
      accounts: body.accounts,
      includeAccounts: body.includeAccounts,
      excludeAccounts: body.excludeAccounts,
      ouIds: body.ouIds,
      memberRoleName: body.memberRoleName,
      accountConcurrency:
        typeof body.accountConcurrency === "number" ? body.accountConcurrency : undefined,
      module: scanModule,
    });
    return NextResponse.json(await overlayScan(result));
  } catch (err) {
    if (err instanceof ScanInProgressError) {
      return NextResponse.json(
        {
          error: "Scan in progress",
          detail: "A scan for this scope is already running. Wait for it to finish.",
          runId: err.runId,
          startedAt: err.startedAt,
        },
        { status: 409 }
      );
    }
    if (err instanceof InvalidRegionError) {
      return NextResponse.json(
        { error: "Invalid regions", detail: err.message, regions: err.regions },
        { status: 400 }
      );
    }
    if (err instanceof InvalidAccountError) {
      return NextResponse.json(
        { error: "Invalid accounts", detail: err.message, values: err.values },
        { status: 400 }
      );
    }
    throw err;
  }
}

/**
 * POST /api/scan — trigger a read-only multi-region (and optionally
 * multi-account) scan (auth required).
 * Body (all optional):
 *   { connectionId } OR { roleArn, externalId },
 *   regions (array | comma list | "all"), region (legacy single), concurrency,
 *   credentialMode, forceFixtures,
 *   scope ("account" | "organization"; default = connection kind),
 *   accounts, includeAccounts, excludeAccounts, ouIds, memberRoleName,
 *   accountConcurrency (org scans).
 * Regions default to SIGHTLINE_REGIONS, else ec2:DescribeRegions discovery.
 * Returns ScanResult including `scanRun` (per-region status, errors, counts).
 * The result is persisted (file store or Postgres); GET /api/scan/latest reads it.
 * 409 { runId } when a scan for the same scope is already running.
 * Falls back to multi-region fixtures when AWS credentials / AssumeRole are missing.
 */
export async function POST(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) {
    return NextResponse.json(auth.body, { status: auth.status });
  }

  try {
    let body: ScanBody = {};
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      body = (await request.json()) as ScanBody;
    }
    return await handleScan(body);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: "Scan failed", detail: message },
      { status: 500 }
    );
  }
}

/**
 * GET /api/scan — scan with ambient/local or active SaaS connection (auth required).
 * Optional query: regions=eu-west-1,us-east-1 (or all), forceFixtures=1,
 * scope=organization, accounts=111111111111,222222222222
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) {
    return NextResponse.json(auth.body, { status: auth.status });
  }

  try {
    const { searchParams } = new URL(request.url);
    return await handleScan({
      regions: searchParams.get("regions") ?? undefined,
      forceFixtures: searchParams.get("forceFixtures") === "1",
      scope: parseScope(searchParams.get("scope")),
      accounts: searchParams.get("accounts") ?? undefined,
      module: searchParams.get("module") ?? undefined,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: "Scan failed", detail: message },
      { status: 500 }
    );
  }
}
