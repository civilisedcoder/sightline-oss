import { NextResponse } from "next/server";
import { authorizeRequest } from "@/lib/auth";
import {
  LlmConfigError,
  getPublicLlmConfig,
  listLlmProviders,
  saveLlmSettings,
  type LlmSettingsInput,
} from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/llm-config — effective AI-layer config (auth required).
 * The API key is never returned: only `apiKeySet` and `apiKeyMasked` (****last4).
 */
export async function GET(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });
  return NextResponse.json({ config: await getPublicLlmConfig(), providers: listLlmProviders() });
}

/**
 * PUT /api/llm-config — save provider settings to `.data/llm-config.json` (auth required).
 * Body: { provider, model?, apiKey?, clearApiKey?, baseUrl?, region?, httpReferer?, appTitle? }.
 * Omit `apiKey` to keep the saved key. Saved values override SIGHTLINE_LLM_* env.
 */
export async function PUT(request: Request) {
  const auth = await authorizeRequest(request);
  if (!auth.ok) return NextResponse.json(auth.body, { status: auth.status });

  let body: LlmSettingsInput;
  try {
    body = (await request.json()) as LlmSettingsInput;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  try {
    const config = await saveLlmSettings(body);
    return NextResponse.json({ config, providers: listLlmProviders() });
  } catch (err) {
    if (err instanceof LlmConfigError) {
      return NextResponse.json({ error: "Invalid LLM settings", detail: err.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Could not save LLM settings" }, { status: 500 });
  }
}
