/**
 * AWS Organizations account discovery (read-only).
 *
 * Uses organizations:ListAccounts (paginated) from the management or
 * delegated-admin credentials and keeps ACTIVE accounts only. An optional OU
 * filter walks organizations:ListChildren (ORGANIZATIONAL_UNIT) recursively
 * and lists accounts with organizations:ListAccountsForParent.
 * Never calls write APIs.
 */

import {
  OrganizationsClient,
  DescribeOrganizationCommand,
  ListAccountsCommand,
  ListAccountsForParentCommand,
  ListChildrenCommand,
  type Account,
} from "@aws-sdk/client-organizations";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { isValidAccountId } from "./assume-role";
import { awsConfig } from "@/lib/aws/endpoint";

/** Read-only Organizations actions Sightline may call. */
export const ORGANIZATIONS_ACTIONS = [
  "organizations:DescribeOrganization",
  "organizations:ListAccounts",
  // Only needed for the optional OU filter:
  "organizations:ListAccountsForParent",
  "organizations:ListChildren",
] as const;

/** Organizations is a global service; its endpoint lives in us-east-1 (aws partition). */
const ORGANIZATIONS_REGION = "us-east-1";

/** OUs are at most 5 levels deep; guard against cycles / runaway recursion. */
const MAX_OU_DEPTH = 6;

export interface OrgAccount {
  accountId: string;
  accountName?: string;
}

export interface OrganizationInfo {
  organizationId?: string;
  managementAccountId?: string;
}

export type OrganizationsLike = Pick<OrganizationsClient, "send">;

export function organizationsClient(
  credentials?: AwsCredentialProvider
): OrganizationsClient {
  return new OrganizationsClient(awsConfig(
    credentials
      ? { region: ORGANIZATIONS_REGION, credentials }
      : { region: ORGANIZATIONS_REGION }
  ));
}

/** ACTIVE accounts only. Prefers the newer `State`, falls back to `Status`. */
export function isActiveAccount(a: Pick<Account, "State" | "Status">): boolean {
  const state = (a.State ?? a.Status ?? "") as string;
  return state === "ACTIVE";
}

function toOrgAccount(a: Account): OrgAccount | undefined {
  if (!a.Id || !isValidAccountId(a.Id) || !isActiveAccount(a)) return undefined;
  return { accountId: a.Id, ...(a.Name ? { accountName: a.Name } : {}) };
}

function sortAccounts(accounts: Iterable<OrgAccount>): OrgAccount[] {
  const byId = new Map<string, OrgAccount>();
  for (const a of accounts) if (!byId.has(a.accountId)) byId.set(a.accountId, a);
  return [...byId.values()].sort((a, b) => a.accountId.localeCompare(b.accountId));
}

export async function describeOrganization(
  client: OrganizationsLike
): Promise<OrganizationInfo> {
  const res = await client.send(new DescribeOrganizationCommand({}));
  return {
    organizationId: res.Organization?.Id,
    managementAccountId: res.Organization?.MasterAccountId,
  };
}

/** organizations:ListAccounts, every page, ACTIVE only, sorted by account id. */
export async function listActiveAccounts(client: OrganizationsLike): Promise<OrgAccount[]> {
  const out: OrgAccount[] = [];
  let next: string | undefined;
  do {
    const page = await client.send(new ListAccountsCommand({ NextToken: next }));
    for (const a of page.Accounts ?? []) {
      const acct = toOrgAccount(a);
      if (acct) out.push(acct);
    }
    next = page.NextToken;
  } while (next);
  return sortAccounts(out);
}

async function accountsForParent(client: OrganizationsLike, parentId: string): Promise<OrgAccount[]> {
  const out: OrgAccount[] = [];
  let next: string | undefined;
  do {
    const page = await client.send(
      new ListAccountsForParentCommand({ ParentId: parentId, NextToken: next })
    );
    for (const a of page.Accounts ?? []) {
      const acct = toOrgAccount(a);
      if (acct) out.push(acct);
    }
    next = page.NextToken;
  } while (next);
  return out;
}

async function childOus(client: OrganizationsLike, parentId: string): Promise<string[]> {
  const out: string[] = [];
  let next: string | undefined;
  do {
    const page = await client.send(
      new ListChildrenCommand({
        ParentId: parentId,
        ChildType: "ORGANIZATIONAL_UNIT",
        NextToken: next,
      })
    );
    for (const c of page.Children ?? []) if (c.Id) out.push(c.Id);
    next = page.NextToken;
  } while (next);
  return out;
}

/** ACTIVE accounts under the given OUs / roots, including nested OUs. */
export async function listActiveAccountsInOus(
  client: OrganizationsLike,
  ouIds: string[]
): Promise<OrgAccount[]> {
  const out: OrgAccount[] = [];
  const seen = new Set<string>();
  const queue = ouIds.map((id) => ({ id, depth: 0 }));
  while (queue.length > 0) {
    const { id, depth } = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(...(await accountsForParent(client, id)));
    if (depth < MAX_OU_DEPTH) {
      for (const child of await childOus(client, id)) {
        queue.push({ id: child, depth: depth + 1 });
      }
    }
  }
  return sortAccounts(out);
}

const OU_ID_RE = /^(ou-[0-9a-z]{4,32}-[a-z0-9]{8,32}|r-[0-9a-z]{4,32})$/;

export function isValidOuId(id: string): boolean {
  return OU_ID_RE.test(id);
}

/** Parse an account-id list from an array or comma/whitespace separated string. */
export function parseAccountList(input: unknown): string[] | undefined {
  if (input === undefined || input === null) return undefined;
  const parts = (Array.isArray(input) ? input.map(String) : String(input).split(/[\s,]+/))
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return undefined;
  const invalid = parts.filter((p) => !isValidAccountId(p));
  if (invalid.length > 0) throw new InvalidAccountError(invalid);
  return [...new Set(parts)];
}

/** Parse an OU / root id list. */
export function parseOuList(input: unknown): string[] | undefined {
  if (input === undefined || input === null) return undefined;
  const parts = (Array.isArray(input) ? input.map(String) : String(input).split(/[\s,]+/))
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return undefined;
  const invalid = parts.filter((p) => !isValidOuId(p));
  if (invalid.length > 0) {
    throw new InvalidAccountError(invalid, `Invalid OU / root id(s): ${invalid.join(", ")}`);
  }
  return [...new Set(parts)];
}

export class InvalidAccountError extends Error {
  constructor(public readonly values: string[], message?: string) {
    super(message ?? `Invalid AWS account id(s): ${values.join(", ")} (expected 12 digits)`);
    this.name = "InvalidAccountError";
  }
}

export interface AccountSelectionInput {
  /** Accounts discovered via ListAccounts (ACTIVE only). Undefined when discovery failed/skipped. */
  discovered?: OrgAccount[];
  /** Explicit accounts from the request; scanned instead of every discovered account. */
  explicit?: string[];
  include?: string[];
  exclude?: string[];
}

export interface AccountSelection {
  accounts: OrgAccount[];
  /** Explicit / included accounts that are not ACTIVE members of the org. */
  notFound: string[];
}

/**
 * Pick the accounts to scan:
 *   explicit list (request `accounts`) → else include list → else every discovered account;
 *   then remove `exclude`. Explicit/included ids missing from discovery are
 *   reported in `notFound` (and dropped) when discovery succeeded; when
 *   discovery is unavailable explicit ids are trusted as-is.
 */
export function selectAccounts(input: AccountSelectionInput): AccountSelection {
  const exclude = new Set(input.exclude ?? []);
  const discovered = input.discovered;
  const byId = new Map((discovered ?? []).map((a) => [a.accountId, a]));
  const wanted = input.explicit?.length ? input.explicit : input.include?.length ? input.include : undefined;

  let accounts: OrgAccount[];
  const notFound: string[] = [];
  if (wanted) {
    accounts = [];
    for (const id of wanted) {
      const hit = byId.get(id);
      if (hit) accounts.push(hit);
      else if (!discovered) accounts.push({ accountId: id });
      else notFound.push(id);
    }
  } else {
    accounts = discovered ?? [];
  }
  return {
    accounts: sortAccounts(accounts.filter((a) => !exclude.has(a.accountId))),
    notFound: notFound.filter((id) => !exclude.has(id)).sort(),
  };
}
