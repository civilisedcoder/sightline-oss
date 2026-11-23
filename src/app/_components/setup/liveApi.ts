"use client";

import type { AwsSetupApi, AwsSetupStatus, ExplainerInput, LlmSetupApi, LlmSetupStatus, SetupOverview, SetupOverviewApi } from "./types";

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; detail?: string };
  if (!res.ok) throw new Error(data.detail ?? data.error ?? `Request failed (${res.status})`);
  return data;
}

function moduleApi<S>(m: "aws" | "llm") {
  return {
    status: () => call<S>(`/api/setup/${m}`),
    patch: (p: unknown) => call<S>(`/api/setup/${m}`, { method: "PUT", body: JSON.stringify(p) }),
    issueExternalId: () => call<{ externalId: string; masked: string; quickCreateUrl: string | null }>(`/api/setup/${m}/external-id`, { method: "POST" }),
    test: () => call<Awaited<ReturnType<AwsSetupApi["test"]>>>(`/api/setup/${m}/test`, { method: "POST" }),
    scan: () => call<{ runId?: string }>(`/api/setup/${m}/scan`, { method: "POST" }),
  };
}

export const liveAwsSetupApi: AwsSetupApi = moduleApi<AwsSetupStatus>("aws");

export const liveLlmSetupApi: LlmSetupApi = {
  ...moduleApi<LlmSetupStatus>("llm"),
  saveExplainer: async ({ provider, apiKey, model }: ExplainerInput) => {
    const r = await call<{ config?: { apiKeyMasked?: string } }>("/api/llm-config", {
      method: "PUT",
      body: JSON.stringify({ provider, ...(apiKey ? { apiKey } : {}), ...(model ? { model } : {}) }),
    });
    return { masked: r.config?.apiKeyMasked };
  },
};

export const liveSetupOverviewApi: SetupOverviewApi = {
  overview: () => call<SetupOverview>("/api/setup"),
  setEnabled: async (m, enabled) => {
    await call(`/api/setup/${m}`, { method: "PUT", body: JSON.stringify({ enabled }) });
  },
};
