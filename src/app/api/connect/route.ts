import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import { isValidRegionName } from "@/lib/scan-engine/regions";
import {
  resolveScannerPrincipal,
  DEFAULT_MEMBER_ROLE_NAME,
  InvalidAccountError,
  assumeCustomerRole,
  buildCustomerTrustPolicy,
  buildMemberTrustPolicy,
  describeOrganization,
  getScannerPrincipalArn,
  isValidRoleName,
  listActiveAccounts,
  listActiveAccountsInOus,
  organizationsClient,
  parseAccountList,
  parseOuList,
  redactSecret,
  selectAccounts,
  type OrganizationSettings,
  saveConnection,
  getActiveConnection,
  getConnection,
  listConnections,
  deleteConnection,
  connectionToPublic,
} from "@/lib/connect";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface ConnectBody {
  id?: string;
  /** "account" (default) or "organization". */
  kind?: "account" | "organization";
  /** Management / delegated-admin role ARN for org connections. */
  roleArn?: string;
  externalId?: string;
  region?: string;
  accountLabel?: string;
  /** Org connections: role assumed in each member account (default SightlineReadOnly). */
  memberRoleName?: string;
  includeAccounts?: string[] | string;
  excludeAccounts?: string[] | string;
  ouIds?: string[] | string;
}

/**
 * POST /api/connect — validate sts:AssumeRole with ExternalId and upsert into
 * `.data/connections.json`. Never returns or logs the full External ID.
 * `kind: "organization"` additionally validates organizations:DescribeOrganization
 * + ListAccounts (read-only) and stores member role name + include/exclude/OU filters.
 * Auth required (Bearer / x-sightline-secret / cookie).
 */
export async function POST(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) {
    return NextResponse.json(auth.body, { status: auth.status });
  }

  let externalIdForRedaction: string | undefined;
  try {
    const body = (await request.json()) as ConnectBody;
    externalIdForRedaction = body.externalId?.trim();
    const roleArn = body.roleArn?.trim();
    const externalId = body.externalId?.trim();
    const region =
      body.region?.trim() ||
      process.env.AWS_REGION ||
      process.env.AWS_DEFAULT_REGION ||
      "us-east-1";
    const accountLabel = body.accountLabel?.trim();
    const id = body.id?.trim();

    if (!roleArn || !externalId) {
      return NextResponse.json(
        { error: "roleArn and externalId are required" },
        { status: 400 }
      );
    }
    if (!isValidRegionName(region)) {
      return NextResponse.json(
        { error: "Invalid region", detail: `Invalid AWS region name: ${region.slice(0, 40)}` },
        { status: 400 }
      );
    }

    const kind = body.kind === "organization" ? "organization" : "account";
    let organization: OrganizationSettings | undefined;
    if (kind === "organization") {
      const memberRoleName = body.memberRoleName?.trim() || DEFAULT_MEMBER_ROLE_NAME;
      if (!isValidRoleName(memberRoleName)) {
        return NextResponse.json(
          { error: "memberRoleName must be an IAM role name (no path)" },
          { status: 400 }
        );
      }
      const includeAccounts = parseAccountList(body.includeAccounts);
      const excludeAccounts = parseAccountList(body.excludeAccounts);
      const ouIds = parseOuList(body.ouIds);
      organization = {
        memberRoleName,
        ...(includeAccounts ? { includeAccounts } : {}),
        ...(excludeAccounts ? { excludeAccounts } : {}),
        ...(ouIds ? { ouIds } : {}),
      };
    }

    const assumed = await assumeCustomerRole({
      roleArn,
      externalId,
      region,
    });

    let orgSummary: { activeAccounts: number; selectedAccounts: number } | undefined;
    if (organization) {
      // Read-only validation of the org role: DescribeOrganization + ListAccounts.
      const org = organizationsClient(assumed.credentials);
      const info = await describeOrganization(org);
      const discovered = organization.ouIds
        ? await listActiveAccountsInOus(org, organization.ouIds)
        : await listActiveAccounts(org);
      const selection = selectAccounts({
        discovered,
        include: organization.includeAccounts,
        exclude: organization.excludeAccounts,
      });
      organization = {
        ...organization,
        ...(info.organizationId ? { organizationId: info.organizationId } : {}),
        ...(info.managementAccountId ? { managementAccountId: info.managementAccountId } : {}),
      };
      orgSummary = {
        activeAccounts: discovered.length,
        selectedAccounts: selection.accounts.length,
      };
    }

    const connection = await saveConnection({
      id,
      kind,
      organization,
      roleArn,
      externalId,
      region,
      accountLabel,
      accountId: assumed.accountId,
      assumedRoleArn: assumed.assumedRoleArn,
    });

    return NextResponse.json({
      ok: true,
      connection: connectionToPublic(connection),
      expiration: assumed.expiration,
      ...(orgSummary
        ? {
            organization: orgSummary,
            memberTrustPolicyTemplate: buildMemberTrustPolicy(roleArn),
          }
        : {}),
      // Never return temporary AWS keys or full External ID to the client.
    });
  } catch (err) {
    if (err instanceof InvalidAccountError) {
      return NextResponse.json(
        { error: "Invalid accounts", detail: err.message, values: err.values },
        { status: 400 }
      );
    }
    const message = redactSecret(
      err instanceof Error ? err.message : String(err),
      externalIdForRedaction
    );
    // Do not echo External ID even if present in error text from callers.
    return NextResponse.json(
      {
        error: "Connect failed",
        detail: message,
        hint: "Ensure the customer role trusts SIGHTLINE_SCANNER_PRINCIPAL_ARN with sts:ExternalId, and that local credentials can call sts:AssumeRole. Organization connections also need organizations:DescribeOrganization and organizations:ListAccounts on the management / delegated-admin role (docs/org-account-policy.json).",
        scannerPrincipalArn: (await resolveScannerPrincipal()).arn ?? getScannerPrincipalArn(),
      },
      { status: 400 }
    );
  }
}

/**
 * GET /api/connect — list connections (masked) + active + trust template.
 * GET /api/connect?id=… — load one connection by id (masked).
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) {
    return NextResponse.json(auth.body, { status: auth.status });
  }

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id")?.trim();

  if (id) {
    const conn = await getConnection(id);
    if (!conn) {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }
    return NextResponse.json({ connection: connectionToPublic(conn) });
  }

  const active = await getActiveConnection();
  const scannerPrincipalArn = (await resolveScannerPrincipal()).arn ?? getScannerPrincipalArn();
  return NextResponse.json({
    active: active ? connectionToPublic(active) : null,
    connections: await listConnections(),
    scannerPrincipalArn,
    trustPolicyTemplate: buildCustomerTrustPolicy(scannerPrincipalArn),
    memberTrustPolicyTemplate: buildMemberTrustPolicy(
      active && active.kind === "organization"
        ? active.roleArn
        : "arn:aws:iam::MANAGEMENT_ACCOUNT_ID:role/SightlineOrgScanner"
    ),
    defaultMemberRoleName: DEFAULT_MEMBER_ROLE_NAME,
  });
}

/**
 * DELETE /api/connect?id=… — remove a persisted connection.
 */
export async function DELETE(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) {
    return NextResponse.json(auth.body, { status: auth.status });
  }

  const { searchParams } = new URL(request.url);
  let id = searchParams.get("id")?.trim();

  if (!id) {
    try {
      const body = (await request.json()) as { id?: string };
      id = body.id?.trim();
    } catch {
      // no body
    }
  }

  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }

  const removed = await deleteConnection(id);
  if (!removed) {
    return NextResponse.json({ error: "Connection not found" }, { status: 404 });
  }

  return NextResponse.json({
    ok: true,
    deletedId: id,
    connections: await listConnections(),
    active: (await getActiveConnection())
      ? connectionToPublic((await getActiveConnection())!)
      : null,
  });
}
