/**
 * SSO / access configuration (admin-managed, stored in the platform store
 * under "access"). The OIDC client secret is SecretBox-sealed and never
 * returned by the API (masked only).
 */
import { openSecret, sealSecret, isSealed } from "@/lib/security/secret-box";
import { getPlatformStore, type PlatformStore } from "@/lib/platform/store";
import { isRole, type Role } from "./rbac";
import { ConfigError } from "@/lib/platform/config-error";

export type OidcProvider = "okta" | "entra" | "google" | "generic";

export interface OidcConfig {
  enabled: boolean;
  provider: OidcProvider;
  issuer: string;
  clientId: string;
  /** Sealed (sl1:…) at rest. */
  clientSecret?: string;
  /** Claim holding group names/ids (Okta "groups", Entra "groups" or "roles"). */
  groupsClaim?: string;
  /** Request the "groups" scope (Okta custom authorization servers). */
  requestGroupsScope?: boolean;
}

/** SAML 2.0 IdP settings (no secrets: the IdP certificate is public). */
export interface SamlConfig {
  enabled: boolean;
  /** Label on the login button, e.g. "Okta" or "ADFS". */
  label?: string;
  idpEntityId: string;
  /** IdP SSO URL (HTTP-Redirect binding), https only. */
  idpSsoUrl: string;
  /** IdP signing certificate(s), PEM or base64 body. */
  idpCert: string | string[];
  /** SP entity ID; defaults to <public URL>/api/auth/saml/metadata. */
  spEntityId?: string;
  nameIdFormat?: string;
  emailAttribute?: string;
  groupsAttribute?: string;
}

export interface RoleMapping {
  /** Entries: an email ("a@x.com"), a domain ("@x.com") or a group ("group:FinOps Admins"). */
  admins: string[];
  editors: string[];
  viewers: string[];
  /** Role for authenticated users who match nothing; "none" refuses them. */
  defaultRole: Role | "none";
}

export interface AccessConfig {
  oidc?: OidcConfig;
  saml?: SamlConfig;
  roleMapping: RoleMapping;
  /** The SIGHTLINE_API_SECRET login form (local admin). Header auth always works. */
  localLogin: boolean;
}

export const DEFAULT_ACCESS: AccessConfig = { roleMapping: { admins: [], editors: [], viewers: [], defaultRole: "none" }, localLogin: true };

export class AccessConfigError extends ConfigError {}

export const PROVIDER_HINTS: Record<OidcProvider, { label: string; issuerExample: string; issuerRe: RegExp; groupsClaim?: string }> = {
  okta: { label: "Okta", issuerExample: "https://your-org.okta.com/oauth2/default", issuerRe: /^https:\/\/[a-z0-9.-]+\.(okta|oktapreview|okta-emea)\.com(\/oauth2\/[A-Za-z0-9]+)?$/, groupsClaim: "groups" },
  entra: { label: "Microsoft Entra ID", issuerExample: "https://login.microsoftonline.com/<tenant-id>/v2.0", issuerRe: /^https:\/\/login\.microsoftonline\.com\/[0-9a-f-]{36}\/v2\.0$/, groupsClaim: "groups" },
  google: { label: "Google Workspace", issuerExample: "https://accounts.google.com", issuerRe: /^https:\/\/accounts\.google\.com$/ },
  generic: { label: "Generic OIDC", issuerExample: "https://idp.example.com", issuerRe: /^https:\/\/[^\s/?#]+(\/[^\s?#]*)?$/ },
};

const ENTRY_RE = /^([^\s@]+@[^\s@]+\.[^\s@]+|@[^\s@]+\.[^\s@]+|group:[^\u0000-\u001f]{1,128})$/;

function cleanList(v: unknown, field: string): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 500) throw new AccessConfigError(`${field} must be a list`);
  return v.map((x) => {
    const s = String(x).trim();
    if (!ENTRY_RE.test(s)) throw new AccessConfigError(`${field}: "${s.slice(0, 60)}" is not an email, @domain or group:name`);
    return s.startsWith("group:") ? s : s.toLowerCase();
  });
}

export async function loadAccessConfig(store: PlatformStore = getPlatformStore()): Promise<AccessConfig> {
  const saved = (await store.getConfig<AccessConfig>("access")) ?? DEFAULT_ACCESS;
  const cfg: AccessConfig = { ...DEFAULT_ACCESS, ...saved, roleMapping: { ...DEFAULT_ACCESS.roleMapping, ...saved.roleMapping } };
  // In-account env override (e.g. from the deployment's secret store).
  const issuer = process.env.SIGHTLINE_OIDC_ISSUER?.trim();
  if (issuer && process.env.SIGHTLINE_OIDC_CLIENT_ID?.trim()) {
    cfg.oidc = {
      enabled: true,
      provider: (process.env.SIGHTLINE_OIDC_PROVIDER as OidcProvider) || "generic",
      issuer,
      clientId: process.env.SIGHTLINE_OIDC_CLIENT_ID.trim(),
      clientSecret: process.env.SIGHTLINE_OIDC_CLIENT_SECRET?.trim(),
      groupsClaim: process.env.SIGHTLINE_OIDC_GROUPS_CLAIM?.trim() || cfg.oidc?.groupsClaim,
    };
  }
  return cfg;
}

export async function oidcClientSecret(cfg: OidcConfig): Promise<string | undefined> {
  if (!cfg.clientSecret) return undefined;
  return isSealed(cfg.clientSecret) ? (await openSecret(cfg.clientSecret, "oidc-client-secret")).value : cfg.clientSecret;
}

const CERT_BODY = /^[A-Za-z0-9+/=\s]{200,20000}$/;
function cleanCert(v: unknown): string {
  const s = String(v ?? "").trim();
  const body = s.replace(/-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----/g, "").trim();
  if (!CERT_BODY.test(body)) throw new AccessConfigError("IdP certificate must be a PEM or base64 X.509 certificate");
  if (/PRIVATE KEY/.test(s)) throw new AccessConfigError("That's a private key. Paste the IdP's public signing certificate.");
  return `-----BEGIN CERTIFICATE-----\n${body.replace(/\s+/g, "").replace(/(.{64})/g, "$1\n").replace(/\n$/, "")}\n-----END CERTIFICATE-----`;
}

export function cleanSaml(raw: unknown): SamlConfig {
  const o = (raw ?? {}) as Record<string, unknown>;
  const idpEntityId = String(o.idpEntityId ?? "").trim();
  if (!idpEntityId || idpEntityId.length > 512 || /\s/.test(idpEntityId)) throw new AccessConfigError("IdP entity ID is required");
  const idpSsoUrl = String(o.idpSsoUrl ?? "").trim();
  if (!/^https:\/\/[^\s/?#]+(\/[^\s#]*)?$/.test(idpSsoUrl)) throw new AccessConfigError("IdP SSO URL must be an https URL");
  const certs = (Array.isArray(o.idpCert) ? o.idpCert : [o.idpCert]).slice(0, 3).map(cleanCert);
  const attr = (k: string) => {
    const v = o[k];
    if (v === undefined || v === "" || v === null) return undefined;
    const s = String(v).trim();
    if (!/^[\w:./#-]{1,256}$/.test(s)) throw new AccessConfigError(`Invalid ${k}`);
    return s;
  };
  const spEntityId = o.spEntityId ? String(o.spEntityId).trim() : undefined;
  if (spEntityId && (spEntityId.length > 512 || /\s/.test(spEntityId))) throw new AccessConfigError("Invalid SP entity ID");
  const label = o.label ? String(o.label).trim().slice(0, 40) : undefined;
  return { enabled: o.enabled === true, label, idpEntityId, idpSsoUrl, idpCert: certs.length === 1 ? certs[0]! : certs, spEntityId, nameIdFormat: attr("nameIdFormat"), emailAttribute: attr("emailAttribute"), groupsAttribute: attr("groupsAttribute") };
}

/** Validate an admin's PUT; keeps the stored secret when none is sent. */
export async function updateAccessConfig(raw: unknown, store: PlatformStore = getPlatformStore()): Promise<AccessConfig> {
  if (!raw || typeof raw !== "object") throw new AccessConfigError("Body must be an object");
  const r = raw as Record<string, unknown>;
  const current = (await store.getConfig<AccessConfig>("access")) ?? DEFAULT_ACCESS;
  const next: AccessConfig = { ...DEFAULT_ACCESS, ...current };
  if (r.localLogin !== undefined) next.localLogin = r.localLogin === true;
  if (r.roleMapping !== undefined) {
    const m = r.roleMapping as Record<string, unknown>;
    const def = m.defaultRole ?? "none";
    if (def !== "none" && !isRole(def)) throw new AccessConfigError("defaultRole must be viewer, editor, admin or none");
    next.roleMapping = { admins: cleanList(m.admins, "admins"), editors: cleanList(m.editors, "editors"), viewers: cleanList(m.viewers, "viewers"), defaultRole: def as RoleMapping["defaultRole"] };
  }
  if (r.oidc !== undefined) {
    const o = r.oidc as Record<string, unknown>;
    const provider = (o.provider ?? "generic") as OidcProvider;
    if (!(provider in PROVIDER_HINTS)) throw new AccessConfigError("Unknown provider");
    const issuer = String(o.issuer ?? "").trim().replace(/\/+$/, "");
    if (!PROVIDER_HINTS[provider].issuerRe.test(issuer)) throw new AccessConfigError(`Issuer must look like ${PROVIDER_HINTS[provider].issuerExample}`);
    const clientId = String(o.clientId ?? "").trim();
    if (!/^[\w.@:/-]{1,256}$/.test(clientId)) throw new AccessConfigError("Client ID is required");
    const groupsClaim = o.groupsClaim === undefined || o.groupsClaim === "" ? PROVIDER_HINTS[provider].groupsClaim : String(o.groupsClaim);
    if (groupsClaim && !/^[\w:./-]{1,64}$/.test(groupsClaim)) throw new AccessConfigError("Invalid groups claim name");
    let clientSecret = current.oidc?.clientSecret;
    if (typeof o.clientSecret === "string" && o.clientSecret.trim()) clientSecret = await sealSecret(o.clientSecret.trim(), "oidc-client-secret");
    next.oidc = { enabled: o.enabled === true, provider, issuer, clientId, clientSecret, groupsClaim, requestGroupsScope: o.requestGroupsScope === true };
  }
  if (r.saml !== undefined) next.saml = r.saml === null ? undefined : cleanSaml(r.saml);
  if (!next.localLogin && !((next.oidc?.enabled || next.saml?.enabled) && next.roleMapping.admins.length)) {
    throw new AccessConfigError("Keep local login on until SSO is enabled with at least one admin mapping (avoids locking everyone out).");
  }
  await store.putConfig("access", next);
  return next;
}

/** Safe view for the API: no secret, only whether one is set and a mask. */
export function publicAccessView(cfg: AccessConfig) {
  return {
    ...cfg,
    oidc: cfg.oidc ? { ...cfg.oidc, clientSecret: undefined, clientSecretSet: Boolean(cfg.oidc.clientSecret) } : undefined,
    envManaged: Boolean(process.env.SIGHTLINE_OIDC_ISSUER),
  };
}

/** Deterministic role mapping: admin > editor > viewer > default. */
export function mapRole(user: { email?: string; emailVerified?: boolean; groups?: string[] }, m: RoleMapping): Role | null {
  const email = user.emailVerified === false ? undefined : user.email?.toLowerCase();
  const domain = email ? `@${email.split("@")[1]}` : undefined;
  const groups = new Set((user.groups ?? []).map((g) => `group:${g}`));
  const hit = (list: string[]) => list.some((e) => (email && e === email) || (domain && e === domain) || groups.has(e));
  if (hit(m.admins)) return "admin";
  if (hit(m.editors)) return "editor";
  if (hit(m.viewers)) return "viewer";
  return m.defaultRole === "none" ? null : m.defaultRole;
}
