import { overlayScan } from "@/lib/plugins/hooks";
import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import {
  findingsToCsv,
  findingsToJsonExport,
} from "@/lib/export/findings-export";
import {
  InvalidAccountError,
  InvalidRegionError,
  type CredentialMode,
  type ScanResult,
} from "@/lib/scan-engine";
import { getScanStore } from "@/lib/store";
import { executeAndStoreScan } from "@/lib/store/scan-service";
import { ScanInProgressError } from "@/lib/store/scan-lock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/scan/export?format=json|csv — download findings (auth required).
 * Exports the latest stored scan; runs (and stores) a new scan only when
 * fresh=1 or scan parameters are given, or when no stored scan exists.
 * Optional query: regions=eu-west-1,us-east-1 (or all), region (legacy single),
 * connectionId, credentialMode, forceFixtures=1, scope=organization,
 * accounts=111111111111,222222222222. Rows include accountId + accountName.
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) {
    return NextResponse.json(auth.body, { status: auth.status });
  }

  try {
    const { searchParams } = new URL(request.url);
    const format = (searchParams.get("format") ?? "json").toLowerCase();
    if (format !== "json" && format !== "csv") {
      return NextResponse.json(
        { error: "format must be json or csv" },
        { status: 400 }
      );
    }

    const credentialMode = searchParams.get("credentialMode") as
      | CredentialMode
      | null;
    const scanParams = ["regions", "region", "connectionId", "credentialMode", "forceFixtures", "scope", "accounts"];
    const wantsFresh =
      searchParams.get("fresh") === "1" || scanParams.some((k) => searchParams.has(k));
    const stored: ScanResult | undefined = wantsFresh ? undefined : await getScanStore().getLatestScan();
    const result = stored ?? await executeAndStoreScan({
      regions: searchParams.get("regions") ?? undefined,
      region: searchParams.get("region") ?? undefined,
      connectionId: searchParams.get("connectionId") ?? undefined,
      credentialMode: credentialMode ?? undefined,
      forceFixtures: searchParams.get("forceFixtures") === "1",
      scope:
        searchParams.get("scope") === "organization"
          ? "organization"
          : searchParams.get("scope") === "account"
            ? "account"
            : undefined,
      accounts: searchParams.get("accounts") ?? undefined,
    });

    const view = await overlayScan(result);
    const stamp = view.scannedAt.replace(/[:.]/g, "-");
    if (format === "csv") {
      const body = findingsToCsv(view.findings);
      return new NextResponse(body, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="sightline-findings-${stamp}.csv"`,
        },
      });
    }

    const body = findingsToJsonExport(view);
    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="sightline-findings-${stamp}.json"`,
      },
    });
  } catch (err) {
    if (err instanceof ScanInProgressError) {
      return NextResponse.json({ error: "Scan in progress", runId: err.runId, startedAt: err.startedAt }, { status: 409 });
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
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: "Export failed", detail: message },
      { status: 500 }
    );
  }
}
