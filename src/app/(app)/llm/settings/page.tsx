"use client";

import { LiveSetupChecklist } from "@/app/_components/setup/LiveSetupChecklist";
import { useCallback, useEffect, useState } from "react";
import type { LlmConfigPublic, LlmProviderInfo } from "@/lib/llm/types";

interface ConfigResponse {
  config?: LlmConfigPublic;
  providers?: LlmProviderInfo[];
  error?: string;
  detail?: string;
}

export default function SettingsPage() {
  const [config, setConfig] = useState<LlmConfigPublic | null>(null);
  const [providers, setProviders] = useState<LlmProviderInfo[]>([]);
  const [provider, setProvider] = useState("none");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [region, setRegion] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [httpReferer, setHttpReferer] = useState("");
  const [appTitle, setAppTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const apply = useCallback((data: ConfigResponse) => {
    if (data.providers) setProviders(data.providers);
    if (!data.config) return;
    const c = data.config;
    setConfig(c);
    setProvider(c.provider);
    setModel(c.model ?? "");
    setBaseUrl(c.baseUrl ?? "");
    setRegion(c.region ?? "");
    setHttpReferer(c.httpReferer ?? "");
    setAppTitle(c.appTitle ?? "");
    setApiKey("");
  }, []);

  useEffect(() => {
    void (async () => {
      const res = await fetch("/api/llm-config");
      const data = (await res.json().catch(() => ({}))) as ConfigResponse;
      if (!res.ok) setError(data.detail ?? data.error ?? `Failed to load (${res.status})`);
      else apply(data);
    })();
  }, [apply]);

  const info = providers.find((p) => p.id === provider);

  async function save(extra: { clearApiKey?: boolean } = {}) {
    setSaving(true);
    setMessage(null);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        provider,
        model: model.trim() || null,
        baseUrl: info?.supportsBaseUrl ? baseUrl.trim() || null : null,
        region: info?.supportsRegion ? region.trim() || null : null,
        httpReferer: provider === "openrouter" ? httpReferer.trim() || null : undefined,
        appTitle: provider === "openrouter" ? appTitle.trim() || null : undefined,
        ...extra,
      };
      if (apiKey.trim()) body.apiKey = apiKey.trim();
      const res = await fetch("/api/llm-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as ConfigResponse;
      if (!res.ok) throw new Error(data.detail ?? data.error ?? `Save failed (${res.status})`);
      apply(data);
      setMessage(extra.clearApiKey ? "Saved API key removed." : "Saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page">
      <h1>Settings · AI layer</h1>
      <LiveSetupChecklist module="llm" />
      <p className="subtitle">
        Bring your own model: AWS Bedrock, OpenAI (or any OpenAI-compatible endpoint) or
        OpenRouter. The AI explains opportunities; every figure is calculated by Sightline&apos;s
        deterministic billing code and any figure the model invents is removed. Provider
        <code> none</code> (default) turns the AI layer off — everything else keeps working.
      </p>

      {config && (
        <div className="card meta" role="status">
          Current: provider=<strong>{config.provider}</strong> ({config.sources.provider}) ·
          model={config.effectiveModel ?? "—"}
          {config.effectiveBaseUrl ? ` · baseUrl=${config.effectiveBaseUrl}` : ""}
          {config.provider === "bedrock" ? ` · region=${config.region ?? "AWS_REGION"}` : ""} · key=
          {config.apiKeySet ? `${config.apiKeyMasked} (${config.sources.apiKey})` : "not set"} ·
          timeout={config.timeoutMs}ms · retries={config.maxRetries}
        </div>
      )}

      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>Provider</span>
          <select value={provider} onChange={(e) => setProvider(e.target.value)} disabled={saving}>
            {(providers.length ? providers : [{ id: "none", label: "None" } as LlmProviderInfo]).map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>

        {provider !== "none" && (
          <label className="field">
            <span>Model{info?.defaultModel ? ` (default ${info.defaultModel})` : " (required)"}</span>
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={
                provider === "bedrock"
                  ? "e.g. anthropic.claude-3-haiku-20240307-v1:0 or eu.anthropic.claude-…"
                  : info?.defaultModel
              }
              autoComplete="off"
            />
          </label>
        )}

        {info?.supportsBaseUrl && (
          <label className="field">
            <span>Base URL (default {info.defaultBaseUrl}; https, or http://localhost for Ollama)</span>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={info.defaultBaseUrl}
              autoComplete="off"
            />
          </label>
        )}

        {info?.supportsRegion && (
          <label className="field">
            <span>Bedrock region (default AWS_REGION)</span>
            <input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="eu-west-1" />
          </label>
        )}

        {info?.requiresApiKey && (
          <label className="field">
            <span>
              API key {config?.apiKeySet ? `(saved: ${config.apiKeyMasked} — leave blank to keep)` : ""}
            </span>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              autoComplete="new-password"
              placeholder={config?.apiKeySet ? "••••••••" : "sk-…"}
            />
          </label>
        )}

        {provider === "bedrock" && (
          <p className="meta">
            Bedrock uses the AWS credential chain of the Sightline host (in-account role / task role),
            never a stored key and never a customer&apos;s scan role. Grant <code>bedrock:InvokeModel</code>{" "}
            on this model only (optional <code>BedrockModelId</code> / <code>bedrock_model_id</code> in the
            in-account templates).
          </p>
        )}

        {provider === "openrouter" && (
          <>
            <label className="field">
              <span>HTTP-Referer (optional, OpenRouter attribution)</span>
              <input value={httpReferer} onChange={(e) => setHttpReferer(e.target.value)} placeholder="https://sightline.example.com" />
            </label>
            <label className="field">
              <span>X-Title (optional)</span>
              <input value={appTitle} onChange={(e) => setAppTitle(e.target.value)} placeholder="Sightline" />
            </label>
          </>
        )}

        <div className="toolbar">
          <button type="submit" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
          {config?.sources.apiKey === "store" && (
            <button type="button" disabled={saving} onClick={() => void save({ clearApiKey: true })}>
              Remove saved key
            </button>
          )}
          {message && <span className="meta">{message}</span>}
        </div>
        {error && (
          <div role="alert" className="meta">
            <strong>Error:</strong> {error}
          </div>
        )}
      </form>

      <div className="card">
        <h2 className="card-title">What leaves your account</h2>
        <p className="meta">
          Only when you click <em>Explain</em>, per opportunity: resource type and short id (e.g.
          vol-…), region, category, confidence, risk, effort, lookback, the deterministic cost /
          saving figures and currency, the recommendation text and evidence summaries (scrubbed).
          Never sent: account ids or names, ARNs, tags, raw evidence, ExternalIds, credentials or
          keys. Keys are stored server-side in <code>.data/llm-config.json</code> (or env), shown
          masked, and never logged.
        </p>
      </div>
    </div>
  );
}
