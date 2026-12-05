/**
 * Append-only audit log. Each entry carries the SHA-256 of the previous one
 * (hash chain), so any edit or deletion in the file/table is detectable with
 * verifyAuditChain. Entries hold who/what/when and small non-secret details:
 * never request bodies, tokens, webhook URLs or passwords.
 */
import { appendWithRetry } from "./chain-lock";
import { createHash, randomUUID } from "crypto";
import { getPlatformStore, type PlatformStore, type StoredAuditEntry } from "./store";

export type AuditAction =
  | "auth.login"
  | "auth.login-failed"
  | "auth.mfa-challenge"
  | "auth.mfa-failed"
  | "user.mfa"
  | "auth.logout"
  | "auth.denied"
  | "api.change"
  | "config.notifications"
  | "config.jira"
  | "config.access"
  | "config.schedule"
  | "scan.run"
  | "cron.run"
  | "pricing.sync"
  | "pricing.restore"
  | "update.check"
  | "cron.rejected"
  | "notify.sent"
  | "notify.failed"
  | "notify.suppressed"
  | "notify.test"
  | "jira.created"
  | "jira.duplicate"
  | "config.virtual-tags"
  | "config.k8s-cluster"
  | "config.llm-usage-source"
  | "config.allocation"
  | "config.unit-metrics"
  | "unit.points"
  | "config.custom-providers"
  | "custom.import"
  | "config.saas-connections"
  | "config.metric-connections"
  | "saas.sync"
  | "config.budgets"
  | "config.reports"
  | "config.dashboards"
  | "report.sent"
  | "export.pdf"
  | "share.created"
  | "share.refreshed"
  | "share.revoked"
  | "user.created"
  | "user.updated"
  | "user.deleted"
  | "user.password"
  | "config.api-keys"
  | "ask.question"
  | "auth.first-run"
  | "setup.external-id-viewed";

export interface AuditActor {
  sub: string;
  email?: string;
  role?: string;
  via?: string;
}

export interface AuditInput {
  action: AuditAction;
  actor: AuditActor;
  target?: string;
  outcome?: "ok" | "denied" | "error";
  details?: Record<string, string | number | boolean | null>;
  ip?: string;
}

const GENESIS = "0".repeat(64);
const SECRETISH = /(secret|token|password|webhook|url|key|authorization|cookie)/i;

/** Defence in depth: drop detail fields that look like secrets. */
export function scrubDetails(d?: AuditInput["details"]): AuditInput["details"] {
  if (!d) return undefined;
  const out: NonNullable<AuditInput["details"]> = {};
  for (const [k, v] of Object.entries(d)) out[k] = SECRETISH.test(k) ? "[redacted]" : typeof v === "string" ? v.slice(0, 300) : v !== null && typeof v === "object" ? "[object]" : v;
  return out;
}

/** Deterministic JSON (sorted keys at every level). */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

function hashOf(e: Omit<StoredAuditEntry, "hash">): string {
  const canonical = canonicalJson(e);
  return createHash("sha256").update(canonical).digest("hex");
}

let chain: Promise<unknown> = Promise.resolve();

/** Append one entry. Never throws to the caller (audit failures are logged). */
export function audit(input: AuditInput, store: PlatformStore = getPlatformStore(), now = new Date()): Promise<StoredAuditEntry | undefined> {
  const p = chain.then(async () => {
    try {
      return await appendWithRetry(async () => {
      const prevHash = (await store.lastAuditHash()) ?? GENESIS;
      const base = {
        id: randomUUID(),
        at: now.toISOString(),
        prevHash,
        action: input.action,
        actor: { sub: input.actor.sub, email: input.actor.email, role: input.actor.role, via: input.actor.via },
        target: input.target?.slice(0, 300),
        outcome: input.outcome ?? "ok",
        details: scrubDetails(input.details),
        ip: input.ip,
      };
      const clean: Omit<StoredAuditEntry, "hash"> = JSON.parse(JSON.stringify(base));
      return { ...clean, hash: hashOf(clean) } as StoredAuditEntry;
      }, (entry) => store.appendAudit(entry));
    } catch (err) {
      console.error("[sightline] audit write failed:", err instanceof Error ? err.name : "error");
      return undefined;
    }
  });
  chain = p;
  return p;
}

/** Check the hash chain (oldest → newest). Returns the first broken entry id, if any. */
export function verifyAuditChain(newestFirst: StoredAuditEntry[]): { ok: boolean; brokenAt?: string } {
  const list = [...newestFirst].reverse();
  for (let i = 0; i < list.length; i++) {
    const e = list[i]!;
    const { hash, ...rest } = e;
    if (hashOf(rest) !== hash) return { ok: false, brokenAt: e.id };
    if (i > 0 && e.prevHash !== list[i - 1]!.hash) return { ok: false, brokenAt: e.id };
  }
  return { ok: true };
}

export function clientIp(headers: Headers): string | undefined {
  const v = headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip")?.trim();
  return v && /^[0-9a-fA-F:.]{2,45}$/.test(v) ? v : undefined;
}
