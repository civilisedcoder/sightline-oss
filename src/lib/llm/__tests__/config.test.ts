import { describe, it, beforeEach, afterEach, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "fs/promises";
import os from "os";
import path from "path";
import {
  getPublicLlmConfig,
  maskApiKey,
  mergeLlmSettings,
  resetLlmSettingsCache,
  resolveLlmConfig,
  resolveLlmConfigSync,
  saveLlmSettings,
} from "@/lib/llm/config";
import { createLlmProvider } from "@/lib/llm/registry";
import { LlmConfigError } from "@/lib/llm/errors";

const ENV_KEYS = [
  "SIGHTLINE_LLM_PROVIDER",
  "SIGHTLINE_LLM_MODEL",
  "SIGHTLINE_LLM_API_KEY",
  "SIGHTLINE_LLM_BASE_URL",
  "SIGHTLINE_LLM_REGION",
  "SIGHTLINE_LLM_STORE",
  "SIGHTLINE_LLM_TIMEOUT_MS",
  "SIGHTLINE_LLM_MAX_RETRIES",
];
const saved: Record<string, string | undefined> = {};

function clearEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.SIGHTLINE_LLM_STORE = "memory";
}

describe("LLM config", () => {
  before(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
  });
  after(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    resetLlmSettingsCache();
  });
  beforeEach(() => {
    clearEnv();
    resetLlmSettingsCache();
  });

  it("defaults to provider none: disabled, no provider instance", async () => {
    const cfg = await resolveLlmConfig();
    assert.equal(cfg.provider, "none");
    assert.equal(createLlmProvider(cfg), null);
    const pub = await getPublicLlmConfig();
    assert.equal(pub.enabled, false);
    assert.equal(pub.apiKeySet, false);
    assert.equal(pub.sources.provider, "default");
  });

  it("reads SIGHTLINE_LLM_* env and masks the key in the public view", async () => {
    process.env.SIGHTLINE_LLM_PROVIDER = "OpenAI";
    process.env.SIGHTLINE_LLM_MODEL = "gpt-4o";
    process.env.SIGHTLINE_LLM_API_KEY = "sk-env-secret-value-WXYZ";
    process.env.SIGHTLINE_LLM_TIMEOUT_MS = "999999";
    process.env.SIGHTLINE_LLM_MAX_RETRIES = "9";
    const cfg = await resolveLlmConfig();
    assert.equal(cfg.provider, "openai");
    assert.equal(cfg.apiKey, "sk-env-secret-value-WXYZ");
    assert.equal(cfg.timeoutMs, 120_000, "timeout clamped");
    assert.equal(cfg.maxRetries, 5, "retries clamped");
    const pub = await getPublicLlmConfig();
    assert.equal(pub.enabled, true);
    assert.equal(pub.apiKeyMasked, "****WXYZ");
    assert.equal(pub.sources.apiKey, "env");
    assert.ok(!JSON.stringify(pub).includes("sk-env-secret"), "public config never contains the key");
  });

  it("ignores an unknown env provider (stays disabled)", async () => {
    process.env.SIGHTLINE_LLM_PROVIDER = "skynet";
    assert.equal((await resolveLlmConfig()).provider, "none");
  });

  it("masks keys to the last 4 and fully masks short keys", () => {
    assert.equal(maskApiKey("sk-1234567890abcd"), "****abcd");
    assert.equal(maskApiKey("short"), "****");
    assert.equal(maskApiKey(undefined), undefined);
  });

  it("saved settings override env; omitted apiKey keeps the saved key; clearApiKey removes it", async () => {
    process.env.SIGHTLINE_LLM_PROVIDER = "openai";
    process.env.SIGHTLINE_LLM_API_KEY = "sk-env-key-AAAA1111";
    let pub = await saveLlmSettings({ provider: "openrouter", apiKey: "sk-or-v1-saved-BBBB2222", model: "openai/gpt-4o" });
    assert.equal(pub.provider, "openrouter");
    assert.equal(pub.apiKeyMasked, "****2222");
    assert.equal(pub.sources.apiKey, "store");
    assert.equal(pub.effectiveBaseUrl, "https://openrouter.ai/api/v1");

    pub = await saveLlmSettings({ provider: "openrouter", model: "anthropic/claude-3.5-haiku" });
    assert.equal(pub.apiKeyMasked, "****2222", "key kept when omitted");
    assert.equal(pub.model, "anthropic/claude-3.5-haiku");

    pub = await saveLlmSettings({ clearApiKey: true });
    assert.equal(pub.apiKeySet, false, "env key for a different provider is not inherited");
    assert.ok(!JSON.stringify(pub).includes("sk-"));
  });

  it("validates input and rejects unsafe values", () => {
    assert.throws(() => mergeLlmSettings({}, { provider: "skynet" }), LlmConfigError);
    assert.throws(() => mergeLlmSettings({}, { provider: "openai", baseUrl: "http://evil.example.com/v1" }), LlmConfigError);
    assert.throws(() => mergeLlmSettings({}, { provider: "openai", baseUrl: "https://user:pw@x.example.com" }), LlmConfigError);
    assert.throws(() => mergeLlmSettings({}, { provider: "openai", baseUrl: "file:///etc/passwd" }), LlmConfigError);
    assert.throws(() => mergeLlmSettings({}, { provider: "openai", model: "gpt 4; rm -rf" }), LlmConfigError);
    assert.throws(() => mergeLlmSettings({}, { provider: "bedrock", region: "mars-1" }), LlmConfigError);
    assert.throws(() => mergeLlmSettings({}, { provider: "openai", apiKey: "has space" }), LlmConfigError);
    const local = mergeLlmSettings({}, { provider: "openai", baseUrl: "http://localhost:11434/v1/" });
    assert.equal(local.baseUrl, "http://localhost:11434/v1");
  });

  it("bedrock never stores an API key; switching provider drops provider-specific fields", () => {
    const s1 = mergeLlmSettings({}, { provider: "openai", apiKey: "sk-abc-12345678", baseUrl: "https://x.example.com/v1" });
    const s2 = mergeLlmSettings(s1, { provider: "bedrock", model: "anthropic.claude-3-haiku-20240307-v1:0", region: "eu-west-2" });
    assert.equal(s2.apiKey, undefined);
    assert.equal(s2.baseUrl, undefined);
    assert.equal(s2.region, "eu-west-2");
    const s3 = mergeLlmSettings(s2, { provider: "none" });
    assert.equal(s3.model, undefined);
    assert.equal(resolveLlmConfigSync(s3).config.provider, "none");
  });
});

describe("LLM config file store", () => {
  const originalCwd = process.cwd();
  let dir = "";
  beforeEach(async () => {
    clearEnv();
    delete process.env.SIGHTLINE_LLM_STORE;
    resetLlmSettingsCache();
    dir = await mkdtemp(path.join(os.tmpdir(), "sightline-llm-"));
    process.chdir(dir);
  });
  afterEach(async () => {
    process.chdir(originalCwd);
    await rm(dir, { recursive: true, force: true });
    process.env.SIGHTLINE_LLM_STORE = "memory";
    resetLlmSettingsCache();
  });

  it("writes .data/llm-config.json with mode 0600 and reloads it", async () => {
    await saveLlmSettings({ provider: "openai", apiKey: "sk-file-key-CCCC3333" });
    const file = path.join(dir, ".data", "llm-config.json");
    const st = await stat(file);
    assert.equal(st.mode & 0o777, 0o600);
    const raw = JSON.parse(await readFile(file, "utf8"));
    assert.equal(raw.provider, "openai");
    resetLlmSettingsCache();
    const pub = await getPublicLlmConfig();
    assert.equal(pub.provider, "openai");
    assert.equal(pub.apiKeyMasked, "****3333");
  });
});
