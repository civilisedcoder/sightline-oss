/**
 * Update checks: is a newer Sightline release out for this edition?
 *
 *  - Community builds ask the public GitHub Releases API for
 *    civilisedcoder/sightline-oss (unauthenticated, with ETag so an unchanged
 *    answer costs nothing).
 *  - Enterprise builds fetch a release manifest signed with the Sightline
 *    feed key (same JWS construction as the price feed), from
 *    SIGHTLINE_UPDATE_URL or the default below. The default is a PLACEHOLDER
 *    until the manifest is hosted (e.g. on signalcost.com); until then the
 *    check fails quietly and the UI simply shows no update.
 *
 * Weekly, cached in the platform store, opt-out with SIGHTLINE_UPDATE_CHECK=off.
 * No telemetry: a plain GET with a generic User-Agent; no version, install id,
 * licence or hostname is sent. Private repositories are never called.
 */
import type { PlatformStore } from "@/lib/platform/store";
import { audit } from "@/lib/platform/audit";
import { MANIFEST_TYP, verifySigned } from "@/lib/pricing/signed";
import { arr, HTTPS_RE, ISO_RE, obj, SchemaError, SEMVER_RE, str } from "@/lib/pricing/validate";
import { safeBaseUrl } from "@/lib/pricing/config";
import { VERSION, type Edition } from "@/lib/version";
import { compareSemver, plainVersion } from "./semver";

export const OSS_REPO = "civilisedcoder/sightline-oss";
export const OSS_RELEASES_URL = `https://api.github.com/repos/${OSS_REPO}/releases/latest`;
export const OSS_IMAGE = "ghcr.io/civilisedcoder/sightline";
export const OSS_CHART = "oci://ghcr.io/civilisedcoder/charts/sightline";
/** PLACEHOLDER: where the signed Enterprise release manifest will be hosted. Not live yet (see docs/upgrading.md). */
export const ENTERPRISE_MANIFEST_URL = "https://signalcost.com/sightline/enterprise/releases/latest.jws";
/** PLACEHOLDER: Enterprise image name until the manifest supplies one. */
export const ENTERPRISE_IMAGE = "ghcr.io/civilisedcoder/sightline-enterprise";
const STATE_KEY = "update-check";
const RETRY_MS = 24 * 3_600_000;

export interface LatestRelease {
  version: string;
  publishedAt?: string;
  notesUrl: string;
  image: string;
  helmChart?: string;
}

export interface UpdateConfig {
  enabled: boolean;
  channel: Edition;
  url: string;
  format: "github" | "manifest";
  intervalHours: number;
  /** True when the URL is the documented placeholder (Enterprise, not configured). */
  placeholder: boolean;
}

export interface UpdateState {
  channel: Edition;
  url: string;
  checkedAt?: string;
  okAt?: string;
  etag?: string;
  latest?: LatestRelease;
  error?: string;
}

export interface UpdateStatus extends UpdateState {
  enabled: boolean;
  current: string;
  updateAvailable: boolean;
  placeholder: boolean;
}

type Env = Readonly<Record<string, string | undefined>>;
type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

export function updateConfig(channel: Edition, env: Env = process.env): UpdateConfig {
  const off = ["off", "false", "0", "no"].includes((env.SIGHTLINE_UPDATE_CHECK ?? "").trim().toLowerCase());
  const raw = env.SIGHTLINE_UPDATE_URL?.trim();
  const custom = raw ? safeBaseUrl(raw) : null;
  const url = custom ?? (channel === "enterprise" ? ENTERPRISE_MANIFEST_URL : OSS_RELEASES_URL);
  const format = /^https:\/\/api\.github\.com\/repos\/[\w.-]+\/[\w.-]+\/releases\/latest$/.test(url) ? "github" : "manifest";
  const h = Number(env.SIGHTLINE_UPDATE_CHECK_INTERVAL_HOURS);
  return { enabled: !off, channel, url, format, intervalHours: Number.isFinite(h) && h >= 1 && h <= 24 * 90 ? h : 168, placeholder: !custom && channel === "enterprise" };
}

/** Validate a GitHub "latest release" response. */
export function parseGithubRelease(raw: unknown, image = OSS_IMAGE, chart = OSS_CHART): LatestRelease {
  const o = obj(raw, "release");
  if (o.draft === true || o.prerelease === true) throw new SchemaError("latest release is a draft or prerelease");
  const tag = str(o.tag_name, "release.tag_name", { max: 60, re: SEMVER_RE });
  const notesUrl = str(o.html_url, "release.html_url", { max: 300, re: /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/tag\/[\w.+-]+$/ });
  const publishedAt = o.published_at === undefined || o.published_at === null ? undefined : str(o.published_at, "release.published_at", { max: 30, re: ISO_RE });
  const v = plainVersion(tag);
  // Image repository and chart without tag/version: the UI and docs append the version.
  return { version: v, publishedAt, notesUrl, image, helmChart: chart };
}

/** Validate a decoded Enterprise release manifest. */
export function parseManifest(text: string, expectEdition?: Edition): LatestRelease {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SchemaError("manifest is not JSON");
  }
  const o = obj(raw, "manifest");
  if (o.schema !== 1 || o.kind !== "sightline-release-manifest") throw new SchemaError("not a Sightline release manifest");
  if (o.edition !== "enterprise" && o.edition !== "community") throw new SchemaError("manifest.edition must be enterprise or community");
  // A manifest for the other edition must not steer this install to the wrong image repository.
  if (expectEdition && o.edition !== expectEdition) throw new SchemaError(`manifest is for the ${o.edition} edition`);
  const l = obj(o.latest, "manifest.latest");
  const version = plainVersion(str(l.version, "manifest.latest.version", { max: 60, re: SEMVER_RE }));
  const image = str(l.image, "manifest.latest.image", { max: 200, re: /^[a-z0-9.-]+(:\d+)?\/[a-z0-9._/-]+$/ });
  const out: LatestRelease = { version, notesUrl: str(l.notesUrl, "manifest.latest.notesUrl", { max: 300, re: HTTPS_RE }), image };
  if (l.publishedAt !== undefined) out.publishedAt = str(l.publishedAt, "manifest.latest.publishedAt", { max: 30, re: ISO_RE });
  if (l.helmChart !== undefined) out.helmChart = str(l.helmChart, "manifest.latest.helmChart", { max: 200, re: /^oci:\/\/[a-z0-9./_-]+$/ });
  if (o.notes !== undefined) arr(o.notes, "manifest.notes", 20);
  return out;
}

export async function loadUpdateState(store: PlatformStore): Promise<UpdateState | undefined> {
  return store.getConfig<UpdateState>(STATE_KEY);
}

export function updateStatus(cfg: UpdateConfig, state: UpdateState | undefined, current = VERSION): UpdateStatus {
  const s: UpdateState = state && state.channel === cfg.channel && state.url === cfg.url ? state : { channel: cfg.channel, url: cfg.url };
  const cmp = s.latest ? compareSemver(s.latest.version, current) : null;
  return { ...s, enabled: cfg.enabled, current, updateAvailable: cfg.enabled && cmp !== null && cmp > 0, placeholder: cfg.placeholder };
}

/** Due weekly after a success; a day after a failure. */
export function updateCheckDue(cfg: UpdateConfig, state: UpdateState | undefined, now: Date): boolean {
  if (!cfg.enabled) return false;
  if (!state || state.channel !== cfg.channel || state.url !== cfg.url || !state.checkedAt) return true;
  const since = now.getTime() - Date.parse(state.checkedAt);
  return state.error ? since >= RETRY_MS : since >= cfg.intervalHours * 3_600_000;
}

/** Fetch and cache the latest release. Never throws: failures are recorded quietly. */
export async function runUpdateCheck(d: { store: PlatformStore; config: UpdateConfig; fetch?: FetchLike; now?: Date; actor?: string; keys?: Readonly<Record<string, string>> }): Promise<UpdateStatus> {
  const cfg = d.config;
  const now = d.now ?? new Date();
  const f: FetchLike = d.fetch ?? ((u, i) => fetch(u, i));
  const prev = await loadUpdateState(d.store);
  const same = prev && prev.channel === cfg.channel && prev.url === cfg.url ? prev : undefined;
  const next: UpdateState = { channel: cfg.channel, url: cfg.url, checkedAt: now.toISOString(), okAt: same?.okAt, etag: same?.etag, latest: same?.latest };
  if (!cfg.enabled) return updateStatus(cfg, same);
  try {
    const headers: Record<string, string> = { "user-agent": "sightline-update-check" };
    if (cfg.format === "github") {
      headers.accept = "application/vnd.github+json";
      headers["x-github-api-version"] = "2022-11-28";
      if (same?.etag && same.latest) headers["if-none-match"] = same.etag;
    }
    const res = await f(cfg.url, { headers, signal: AbortSignal.timeout(20_000) });
    if (res.status === 304 && same?.latest) {
      next.okAt = now.toISOString();
    } else if (!res.ok) {
      throw new Error(res.status === 404 ? (cfg.format === "github" ? "no published release found (or the repository isn't public yet)" : "no release manifest published at this URL yet") : `HTTP ${res.status}`);
    } else {
      const text = await res.text();
      if (text.length > 1_000_000) throw new Error("response too large");
      if (cfg.format === "github") {
        next.latest = parseGithubRelease(JSON.parse(text));
        const etag = res.headers.get("etag");
        next.etag = etag && etag.length < 200 ? etag : undefined;
      } else {
        const { payload } = await verifySigned(text, MANIFEST_TYP, d.keys);
        next.latest = parseManifest(payload, cfg.channel);
        next.etag = undefined;
      }
      next.okAt = now.toISOString();
    }
    next.error = undefined;
  } catch (e) {
    next.error = (e instanceof Error ? (e.name === "TimeoutError" ? "timed out" : e.message) : "check failed").slice(0, 200);
  }
  await d.store.putConfig(STATE_KEY, next);
  if (d.actor) await audit({ action: "update.check", actor: { sub: d.actor, via: "session" }, target: cfg.channel, outcome: next.error ? "error" : "ok", details: { latest: next.latest?.version ?? null } }, d.store, now).catch(() => undefined);
  return updateStatus(cfg, next);
}
