/**
 * LLM config: env (SIGHTLINE_LLM_*) plus optional overrides saved from
 * /settings into `.data/llm-config.json` (server-side only, mode 0600).
 * The API key is never returned to the client (masked to last 4) and never logged.
 * At rest it is SecretBox-encrypted (`apiKeySealed`); a legacy plaintext
 * `apiKey` in the file is migrated (re-written encrypted) on first read.
 *
 * Precedence per field: saved settings > env > provider default. Env model /
 * key / base URL are only inherited when the effective provider is the env provider.
 * SIGHTLINE_LLM_STORE=memory keeps settings in memory (tests, read-only FS).
 */

import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import { canEncrypt, openSecret, sealSecret } from "@/lib/security/secret-box";
import { LlmConfigError } from "./errors";

const API_KEY_PURPOSE = "llm-api-key";
import { isLocalBaseUrl } from "./providers/openai";
import { getLlmProviderInfo, isKnownLlmProvider } from "./registry";
import type { LlmConfig, LlmConfigPublic, LlmConfigSource, LlmProviderId } from "./types";

export const DEFAULT_LLM_TIMEOUT_MS = 30_000;
export const DEFAULT_LLM_MAX_RETRIES = 2;

/** Persisted settings (server-side). */
export interface StoredLlmSettings {
  provider?: LlmProviderId;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  region?: string;
  httpReferer?: string;
  appTitle?: string;
  updatedAt?: string;
}

/** PUT /api/llm-config body. `apiKey` omitted = keep; `clearApiKey` = remove. */
export interface LlmSettingsInput {
  provider?: string;
  model?: string | null;
  apiKey?: string | null;
  clearApiKey?: boolean;
  baseUrl?: string | null;
  region?: string | null;
  httpReferer?: string | null;
  appTitle?: string | null;
}

type Cache = { settings: StoredLlmSettings; loaded: boolean };
const globalKey = "__sightlineLlmSettings" as const;
const g = globalThis as typeof globalThis & { [globalKey]?: Cache };
const cache: Cache = (g[globalKey] ??= { settings: {}, loaded: false });

function storePath(): string {
  return path.join(process.cwd(), ".data", "llm-config.json");
}

function fileEnabled(): boolean {
  return (process.env.SIGHTLINE_LLM_STORE ?? "file").toLowerCase() !== "memory";
}

function clampInt(raw: string | undefined, def: number, min: number, max: number): number {
  const n = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : def;
}

function envStr(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

export function maskApiKey(key?: string): string | undefined {
  if (!key) return undefined;
  if (key.length <= 8) return "****";
  return `****${key.slice(-4)}`;
}

export async function loadStoredLlmSettings(): Promise<StoredLlmSettings> {
  if (cache.loaded) return cache.settings;
  cache.loaded = true;
  if (!fileEnabled()) return cache.settings;
  let parsed: (StoredLlmSettings & { apiKeySealed?: string }) | undefined;
  try {
    parsed = JSON.parse(await readFile(storePath(), "utf8")) as StoredLlmSettings & { apiKeySealed?: string };
  } catch {
    // Missing / unreadable: env only.
  }
  if (!parsed || typeof parsed !== "object") return cache.settings;
  const { apiKeySealed, ...rest } = parsed;
  const settings: StoredLlmSettings = { ...rest };
  let rotated = false;
  try {
    if (apiKeySealed) {
      const opened = await openSecret(apiKeySealed, API_KEY_PURPOSE);
      settings.apiKey = opened.value;
      rotated = opened.migrated;
    }
  } catch {
    // Wrong / rotated key: drop the stored key rather than fail; user re-enters it.
    console.warn("[sightline] Stored LLM API key could not be decrypted; re-enter it in Settings.");
    delete settings.apiKey;
  }
  cache.settings = settings;
  if (((rest.apiKey && !apiKeySealed) || rotated) && canEncrypt()) {
    // Legacy plaintext, or sealed with a previous key during a rotation: rewrite with the current key.
    // Legacy plaintext key on disk → rewrite encrypted.
    await persistLlmSettings(settings).catch(() => undefined);
  }
  return cache.settings;
}

/** Write settings to disk with the API key sealed (never plaintext). */
async function persistLlmSettings(settings: StoredLlmSettings): Promise<void> {
  const { apiKey, ...rest } = settings;
  const onDisk: StoredLlmSettings & { apiKeySealed?: string } = { ...rest };
  if (apiKey) {
    if (canEncrypt()) onDisk.apiKeySealed = await sealSecret(apiKey, API_KEY_PURPOSE);
    else onDisk.apiKey = apiKey; // No key material at all (auth not configured): legacy behaviour.
  }
  await mkdir(path.dirname(storePath()), { recursive: true });
  await writeFile(storePath(), JSON.stringify(onDisk, null, 2), { encoding: "utf8", mode: 0o600 });
}

/** Test helper: forget cached settings. */
export function resetLlmSettingsCache(settings: StoredLlmSettings = {}, loaded = false): void {
  cache.settings = settings;
  cache.loaded = loaded;
}

interface Resolved {
  config: LlmConfig;
  sources: LlmConfigPublic["sources"];
}

export function resolveLlmConfigSync(stored: StoredLlmSettings): Resolved {
  const envProviderRaw = envStr("SIGHTLINE_LLM_PROVIDER")?.toLowerCase();
  const envProvider = envProviderRaw && isKnownLlmProvider(envProviderRaw) ? envProviderRaw : undefined;
  const provider: LlmProviderId = stored.provider ?? envProvider ?? "none";
  const providerSource: LlmConfigSource = stored.provider ? "store" : envProvider ? "env" : "default";
  const inheritEnv = provider === (envProvider ?? "none") || !stored.provider;

  const pick = (storedVal: string | undefined, envName: string): [string | undefined, LlmConfigSource] => {
    if (storedVal) return [storedVal, "store"];
    const e = inheritEnv ? envStr(envName) : undefined;
    return e ? [e, "env"] : [undefined, "default"];
  };
  const [model, modelSrc] = pick(stored.model, "SIGHTLINE_LLM_MODEL");
  const [apiKey, keySrc] = pick(stored.apiKey, "SIGHTLINE_LLM_API_KEY");
  const [baseUrl, baseSrc] = pick(stored.baseUrl, "SIGHTLINE_LLM_BASE_URL");
  const [region, regionSrc] = pick(stored.region, "SIGHTLINE_LLM_REGION");

  return {
    config: {
      provider,
      model,
      apiKey,
      baseUrl,
      region,
      httpReferer: stored.httpReferer ?? envStr("SIGHTLINE_LLM_HTTP_REFERER"),
      appTitle: stored.appTitle ?? envStr("SIGHTLINE_LLM_APP_TITLE") ?? "Sightline",
      timeoutMs: clampInt(process.env.SIGHTLINE_LLM_TIMEOUT_MS, DEFAULT_LLM_TIMEOUT_MS, 1000, 120_000),
      maxRetries: clampInt(process.env.SIGHTLINE_LLM_MAX_RETRIES, DEFAULT_LLM_MAX_RETRIES, 0, 5),
    },
    sources: {
      provider: providerSource,
      model: modelSrc,
      apiKey: keySrc,
      baseUrl: baseSrc,
      region: regionSrc,
    },
  };
}

export async function resolveLlmConfig(): Promise<LlmConfig> {
  return resolveLlmConfigSync(await loadStoredLlmSettings()).config;
}

export function toPublicLlmConfig(resolved: Resolved): LlmConfigPublic {
  const { config, sources } = resolved;
  const info = getLlmProviderInfo(config.provider);
  return {
    provider: config.provider,
    enabled: config.provider !== "none",
    model: config.model,
    baseUrl: config.baseUrl,
    region: config.region,
    httpReferer: config.httpReferer,
    appTitle: config.appTitle,
    apiKeySet: Boolean(config.apiKey),
    apiKeyMasked: maskApiKey(config.apiKey),
    timeoutMs: config.timeoutMs,
    maxRetries: config.maxRetries,
    sources,
    effectiveModel: config.model ?? info?.defaultModel,
    effectiveBaseUrl: info?.supportsBaseUrl ? (config.baseUrl ?? info.defaultBaseUrl) : undefined,
  };
}

export async function getPublicLlmConfig(): Promise<LlmConfigPublic> {
  return toPublicLlmConfig(resolveLlmConfigSync(await loadStoredLlmSettings()));
}

const MODEL_RE = /^[A-Za-z0-9._:/@+-]{1,200}$/;
const REGION_RE = /^[a-z]{2}(-gov|-iso[a-z]?)?-[a-z]+-\d{1,2}$/;

function validUrl(raw: string, field: string, allowLocalHttp: boolean): string {
  if (raw.length > 500) throw new LlmConfigError(`${field} is too long`);
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new LlmConfigError(`${field} must be a valid URL`);
  }
  if (u.username || u.password) throw new LlmConfigError(`${field} must not contain credentials`);
  const localHttp = allowLocalHttp && u.protocol === "http:" && isLocalBaseUrl(raw);
  if (u.protocol !== "https:" && !localHttp) {
    throw new LlmConfigError(`${field} must use https (http is allowed only for localhost)`);
  }
  return raw.replace(/\/+$/, "");
}

function cleanOptional(v: string | null | undefined): string | undefined | null {
  if (v === null) return null; // explicit clear
  if (v === undefined) return undefined; // keep
  const t = String(v).trim();
  return t ? t : null;
}

/**
 * Validate a settings update and merge it into the current stored settings.
 * Throws LlmConfigError with a user-safe message (never echoes the key).
 */
export function mergeLlmSettings(current: StoredLlmSettings, input: LlmSettingsInput): StoredLlmSettings {
  const next: StoredLlmSettings = { ...current };

  if (input.provider !== undefined) {
    const p = String(input.provider).trim().toLowerCase();
    if (!isKnownLlmProvider(p)) throw new LlmConfigError(`Unknown provider "${p.slice(0, 40)}"`);
    if (p !== current.provider) {
      // Switching provider: drop provider-specific values unless re-supplied.
      delete next.model;
      delete next.baseUrl;
      delete next.region;
      if (input.apiKey === undefined) delete next.apiKey;
    }
    next.provider = p;
  }

  const model = cleanOptional(input.model);
  if (model === null) delete next.model;
  else if (model !== undefined) {
    if (!MODEL_RE.test(model)) throw new LlmConfigError("model contains unsupported characters");
    next.model = model;
  }

  const baseUrl = cleanOptional(input.baseUrl);
  if (baseUrl === null) delete next.baseUrl;
  else if (baseUrl !== undefined) next.baseUrl = validUrl(baseUrl, "baseUrl", true);

  const region = cleanOptional(input.region);
  if (region === null) delete next.region;
  else if (region !== undefined) {
    if (!REGION_RE.test(region)) throw new LlmConfigError("region must be an AWS region name, e.g. eu-west-1");
    next.region = region;
  }

  const referer = cleanOptional(input.httpReferer);
  if (referer === null) delete next.httpReferer;
  else if (referer !== undefined) next.httpReferer = validUrl(referer, "httpReferer", true);

  const title = cleanOptional(input.appTitle);
  if (title === null) delete next.appTitle;
  else if (title !== undefined) {
    if (title.length > 100 || /[\r\n]/.test(title)) throw new LlmConfigError("appTitle must be one line, ≤ 100 chars");
    next.appTitle = title;
  }

  if (input.clearApiKey) {
    delete next.apiKey;
  } else if (typeof input.apiKey === "string" && input.apiKey.trim()) {
    const key = input.apiKey.trim();
    if (key.length > 500 || /\s/.test(key)) throw new LlmConfigError("apiKey must be a single token without spaces");
    next.apiKey = key;
  }

  const provider = next.provider;
  const info = provider ? getLlmProviderInfo(provider) : undefined;
  if (info && !info.supportsBaseUrl) delete next.baseUrl;
  if (info && !info.supportsRegion) delete next.region;
  if (provider === "none") {
    delete next.apiKey;
    delete next.model;
  }
  if (provider === "bedrock") delete next.apiKey; // Bedrock uses the AWS credential chain only.

  next.updatedAt = new Date().toISOString();
  return next;
}

export async function saveLlmSettings(input: LlmSettingsInput): Promise<LlmConfigPublic> {
  const current = await loadStoredLlmSettings();
  const next = mergeLlmSettings(current, input);
  cache.settings = next;
  if (fileEnabled()) await persistLlmSettings(next);
  return toPublicLlmConfig(resolveLlmConfigSync(next));
}
