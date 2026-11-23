/**
 * v0 connection store — file-based JSON under `.data/connections.json`.
 * Never stores AWS access keys. External IDs are persisted for AssumeRole,
 * encrypted at rest with SecretBox (KMS envelope or local AES-256-GCM), never
 * logged in full and masked in list/API responses. Legacy plaintext External
 * IDs are re-written encrypted the first time the file is read.
 */

import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import { randomUUID } from "crypto";
import { canEncrypt, isSealed, openSecret, sealSecret } from "@/lib/security/secret-box";

const EXTERNAL_ID_PURPOSE = "external-id";

/**
 * Organization settings for an org connection. `roleArn` on the connection is
 * then the management / delegated-admin role; `memberRoleName` is assumed in
 * each member account (arn:aws:iam::<acct>:role/<memberRoleName>) with the
 * same External ID.
 */
export interface OrganizationSettings {
  memberRoleName: string;
  /** Only scan these accounts (default: every ACTIVE account). */
  includeAccounts?: string[];
  /** Never scan these accounts. */
  excludeAccounts?: string[];
  /** Only scan accounts under these OUs / roots (nested OUs included). */
  ouIds?: string[];
  organizationId?: string;
  managementAccountId?: string;
}

/** "account" (default; legacy records have no `kind`) or "organization". */
export type ConnectionKind = "account" | "organization";

export interface ConnectionConfig {
  id: string;
  /** Absent on legacy records → "account". */
  kind?: ConnectionKind;
  roleArn: string;
  externalId: string;
  region: string;
  accountLabel?: string;
  accountId?: string;
  assumedRoleArn?: string;
  /** Present only when kind === "organization". */
  organization?: OrganizationSettings;
  createdAt: string;
  updatedAt: string;
}

/** Public view — externalId masked (last 4 only). */
export interface ConnectionPublic {
  id: string;
  kind: ConnectionKind;
  roleArn: string;
  region: string;
  accountLabel?: string;
  accountId?: string;
  assumedRoleArn?: string;
  organization?: OrganizationSettings;
  createdAt: string;
  updatedAt: string;
  /** e.g. ****abcd — never the full External ID */
  externalIdMasked: string;
}

interface StoreFile {
  activeConnectionId: string | null;
  connections: ConnectionConfig[];
}

const DATA_DIR = path.join(process.cwd(), ".data");
const STORE_PATH = path.join(DATA_DIR, "connections.json");

function maskExternalId(externalId: string): string {
  if (!externalId) return "****";
  const last4 = externalId.slice(-4);
  return `****${last4}`;
}

export function connectionKind(conn: Pick<ConnectionConfig, "kind" | "organization">): ConnectionKind {
  return conn.kind === "organization" && conn.organization ? "organization" : "account";
}

function toPublic(conn: ConnectionConfig): ConnectionPublic {
  const kind = connectionKind(conn);
  return {
    id: conn.id,
    kind,
    roleArn: conn.roleArn,
    region: conn.region,
    accountLabel: conn.accountLabel,
    accountId: conn.accountId,
    assumedRoleArn: conn.assumedRoleArn,
    ...(kind === "organization" ? { organization: { ...conn.organization! } } : {}),
    createdAt: conn.createdAt,
    updatedAt: conn.updatedAt,
    externalIdMasked: maskExternalId(conn.externalId),
  };
}

async function ensureStore(): Promise<StoreFile> {
  try {
    const raw = await readFile(STORE_PATH, "utf8");
    const parsed = JSON.parse(raw) as StoreFile;
    if (!Array.isArray(parsed.connections)) {
      return { activeConnectionId: null, connections: [] };
    }
    let needsMigration = false;
    const connections = await Promise.all(
      parsed.connections.map(async (c) => {
        if (typeof c.externalId !== "string" || !c.externalId) return c;
        const opened = await openSecret(c.externalId, EXTERNAL_ID_PURPOSE);
        if (opened.migrated) needsMigration = true;
        return { ...c, externalId: opened.value };
      })
    );
    const data = { activeConnectionId: parsed.activeConnectionId ?? null, connections };
    if (needsMigration && canEncrypt()) {
      // Transparent migration: plaintext External IDs → encrypted at rest.
      await writeStore(data).catch(() => undefined);
    }
    return data;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return { activeConnectionId: null, connections: [] };
    }
    throw err;
  }
}

async function writeStore(data: StoreFile): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  // Never include AWS access keys — store schema has none. External IDs are sealed.
  const sealed: StoreFile = {
    activeConnectionId: data.activeConnectionId,
    connections: await Promise.all(
      data.connections.map(async (c) => ({
        ...c,
        externalId:
          !c.externalId || isSealed(c.externalId) || !canEncrypt()
            ? c.externalId
            : await sealSecret(c.externalId, EXTERNAL_ID_PURPOSE),
      }))
    ),
  };
  await writeFile(STORE_PATH, JSON.stringify(sealed, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
}

export type SaveConnectionInput = {
  id?: string;
  /** Omit (or "account") for single-account connections — stored exactly as before. */
  kind?: ConnectionKind;
  organization?: OrganizationSettings;
  roleArn: string;
  externalId: string;
  region: string;
  accountLabel?: string;
  accountId?: string;
  assumedRoleArn?: string;
};

/**
 * Upsert a connection by id (or create a new one).
 * Sets it as the active connection.
 */
export async function saveConnection(
  input: SaveConnectionInput
): Promise<ConnectionConfig> {
  const data = await ensureStore();
  const now = new Date().toISOString();
  const existingIdx = input.id
    ? data.connections.findIndex((c) => c.id === input.id)
    : -1;

  const org =
    input.kind === "organization" && input.organization
      ? { kind: "organization" as const, organization: input.organization }
      : undefined;

  let record: ConnectionConfig;
  if (existingIdx >= 0) {
    const prev = data.connections[existingIdx]!;
    record = {
      ...prev,
      roleArn: input.roleArn,
      externalId: input.externalId,
      region: input.region,
      accountLabel: input.accountLabel ?? prev.accountLabel,
      accountId: input.accountId ?? prev.accountId,
      assumedRoleArn: input.assumedRoleArn ?? prev.assumedRoleArn,
      updatedAt: now,
    };
    // Switching kind replaces org settings; single-account records carry no kind/org keys.
    delete record.kind;
    delete record.organization;
    if (org) Object.assign(record, org);
    data.connections[existingIdx] = record;
  } else {
    record = {
      id: input.id ?? `conn-${randomUUID()}`,
      roleArn: input.roleArn,
      externalId: input.externalId,
      region: input.region,
      accountLabel: input.accountLabel,
      accountId: input.accountId,
      assumedRoleArn: input.assumedRoleArn,
      ...(org ?? {}),
      createdAt: now,
      updatedAt: now,
    };
    data.connections.push(record);
  }

  data.activeConnectionId = record.id;
  await writeStore(data);
  return record;
}

export async function getConnection(
  id?: string
): Promise<ConnectionConfig | undefined> {
  const data = await ensureStore();
  if (id) return data.connections.find((c) => c.id === id);
  if (data.activeConnectionId) {
    return data.connections.find((c) => c.id === data.activeConnectionId);
  }
  return undefined;
}

export async function getActiveConnection(): Promise<
  ConnectionConfig | undefined
> {
  return getConnection();
}

/** List connections with masked External IDs (safe for UI / API). */
export async function listConnections(): Promise<ConnectionPublic[]> {
  const data = await ensureStore();
  return data.connections.map(toPublic);
}

export async function deleteConnection(id: string): Promise<boolean> {
  const data = await ensureStore();
  const before = data.connections.length;
  data.connections = data.connections.filter((c) => c.id !== id);
  if (data.activeConnectionId === id) {
    data.activeConnectionId = data.connections[0]?.id ?? null;
  }
  if (data.connections.length === before) return false;
  await writeStore(data);
  return true;
}

export async function clearConnections(): Promise<void> {
  await writeStore({ activeConnectionId: null, connections: [] });
}

export function connectionToPublic(conn: ConnectionConfig): ConnectionPublic {
  return toPublic(conn);
}

export { maskExternalId, STORE_PATH as CONNECTIONS_STORE_PATH };
