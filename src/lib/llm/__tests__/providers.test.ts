import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createOpenAiProvider, OPENAI_DEFAULT_BASE_URL } from "@/lib/llm/providers/openai";
import { createOpenRouterProvider, OPENROUTER_BASE_URL } from "@/lib/llm/providers/openrouter";
import { createBedrockProvider, mapBedrockError, type ConverseClient } from "@/lib/llm/providers/bedrock";
import { createLlmProvider, listLlmProviders, registerLlmProvider } from "@/lib/llm/registry";
import { LlmConfigError, LlmError } from "@/lib/llm/errors";
import type { LlmConfig } from "@/lib/llm/types";

const base: LlmConfig = { provider: "openai", timeoutMs: 5000, maxRetries: 0 };
const noSleep = { sleep: async () => {} };

type Captured = { url: string; init: RequestInit };

function mockFetch(responses: (() => Response)[], captured: Captured[] = []) {
  let i = 0;
  const fn = async (url: string, init: RequestInit) => {
    captured.push({ url, init });
    const r = responses[Math.min(i, responses.length - 1)];
    i += 1;
    return r();
  };
  return { fn, captured, calls: () => i };
}

const okBody = {
  model: "gpt-4o-mini-2024-07-18",
  choices: [{ message: { role: "assistant", content: '{"ok":true}' }, finish_reason: "stop" }],
  usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
};
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("openai provider (fetch, Chat Completions)", () => {
  it("sends the Chat Completions request shape and parses text + usage", async () => {
    const m = mockFetch([json(okBody)]);
    const p = createOpenAiProvider({ ...base, apiKey: "sk-test-1234567890abcd", model: "gpt-4o-mini" }, { fetch: m.fn });
    const res = await p.complete({
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 123,
      temperature: 0.1,
      responseFormat: "json",
    });
    assert.equal(m.captured[0].url, `${OPENAI_DEFAULT_BASE_URL}/chat/completions`);
    const headers = m.captured[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer sk-test-1234567890abcd");
    assert.equal(headers["Content-Type"], "application/json");
    assert.equal(m.captured[0].init.method, "POST");
    const body = JSON.parse(String(m.captured[0].init.body));
    assert.deepEqual(body, {
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "hi" },
      ],
      max_tokens: 123,
      temperature: 0.1,
      response_format: { type: "json_object" },
    });
    assert.equal(res.text, '{"ok":true}');
    assert.equal(res.provider, "openai");
    assert.equal(res.model, "gpt-4o-mini-2024-07-18");
    assert.equal(res.finishReason, "stop");
    assert.deepEqual(res.usage, { inputTokens: 11, outputTokens: 7, totalTokens: 18 });
  });

  it("supports any OpenAI-compatible base URL (trailing slash trimmed, no native JSON mode)", async () => {
    const m = mockFetch([json(okBody)]);
    const p = createOpenAiProvider(
      { ...base, apiKey: "key-abcdefgh1234", baseUrl: "https://llm.internal.example.com/v1/", model: "llama3" },
      { fetch: m.fn }
    );
    await p.complete({ messages: [{ role: "user", content: "x" }], responseFormat: "json" });
    assert.equal(m.captured[0].url, "https://llm.internal.example.com/v1/chat/completions");
    const body = JSON.parse(String(m.captured[0].init.body));
    assert.equal(body.response_format, undefined);
    assert.equal(body.model, "llama3");
  });

  it("allows keyless localhost (Ollama) but requires a key for remote endpoints", () => {
    assert.doesNotThrow(() =>
      createOpenAiProvider({ ...base, baseUrl: "http://localhost:11434/v1", model: "llama3" })
    );
    assert.throws(() => createOpenAiProvider({ ...base }), LlmConfigError);
  });

  it("maps HTTP errors to typed errors and never echoes the key", async () => {
    const key = "sk-live-SECRETSECRET9999";
    const m = mockFetch([json({ error: { message: `Incorrect API key provided: ${key}` } }, 401)]);
    const p = createOpenAiProvider({ ...base, apiKey: key }, { fetch: m.fn });
    await assert.rejects(
      p.complete({ messages: [{ role: "user", content: "x" }] }),
      (err: unknown) => {
        assert.ok(err instanceof LlmError);
        assert.equal(err.code, "auth");
        assert.equal(err.status, 401);
        assert.equal(err.retryable, false);
        assert.ok(!err.message.includes(key));
        assert.ok(!err.message.includes("SECRETSECRET"));
        return true;
      }
    );
    assert.equal(m.calls(), 1, "auth errors are not retried");
  });

  it("maps 400 → bad_request, 404 → not_found, missing content → invalid_response", async () => {
    for (const [status, code] of [
      [400, "bad_request"],
      [404, "not_found"],
    ] as const) {
      const p = createOpenAiProvider({ ...base, apiKey: "sk-x-1234567890" }, { fetch: mockFetch([json({}, status)]).fn });
      await assert.rejects(p.complete({ messages: [{ role: "user", content: "x" }] }), { code });
    }
    const p = createOpenAiProvider(
      { ...base, apiKey: "sk-x-1234567890" },
      { fetch: mockFetch([json({ choices: [] })]).fn }
    );
    await assert.rejects(p.complete({ messages: [{ role: "user", content: "x" }] }), { code: "invalid_response" });
  });
});

describe("openrouter provider", () => {
  it("posts to openrouter.ai/api/v1 with optional HTTP-Referer / X-Title", async () => {
    const m = mockFetch([json(okBody)]);
    const p = createOpenRouterProvider(
      {
        ...base,
        provider: "openrouter",
        apiKey: "sk-or-v1-abcdef123456",
        model: "anthropic/claude-3.5-haiku",
        httpReferer: "https://sightline.example.com",
        appTitle: "Sightline",
      },
      { fetch: m.fn }
    );
    const res = await p.complete({ messages: [{ role: "user", content: "x" }], responseFormat: "json" });
    assert.equal(m.captured[0].url, `${OPENROUTER_BASE_URL}/chat/completions`);
    const h = m.captured[0].init.headers as Record<string, string>;
    assert.equal(h.Authorization, "Bearer sk-or-v1-abcdef123456");
    assert.equal(h["HTTP-Referer"], "https://sightline.example.com");
    assert.equal(h["X-Title"], "Sightline");
    const body = JSON.parse(String(m.captured[0].init.body));
    assert.equal(body.model, "anthropic/claude-3.5-haiku");
    assert.deepEqual(body.response_format, { type: "json_object" });
    assert.equal(res.provider, "openrouter");
  });

  it("omits attribution headers when unset and requires a key", async () => {
    const m = mockFetch([json(okBody)]);
    const p = createOpenRouterProvider({ ...base, provider: "openrouter", apiKey: "sk-or-v1-abcdef123456" }, { fetch: m.fn });
    await p.complete({ messages: [{ role: "user", content: "x" }] });
    const h = m.captured[0].init.headers as Record<string, string>;
    assert.equal(h["HTTP-Referer"], undefined);
    assert.equal(h["X-Title"], undefined);
    assert.throws(() => createOpenRouterProvider({ ...base, provider: "openrouter" }), LlmConfigError);
  });
});

describe("bedrock provider (Converse)", () => {
  function mockClient(impl: (input: unknown) => unknown) {
    const inputs: unknown[] = [];
    const client: ConverseClient = {
      async send(cmd) {
        inputs.push(cmd.input);
        return impl(cmd.input) as never;
      },
    };
    return { client, inputs };
  }

  it("builds a Converse request and parses text + usage", async () => {
    const m = mockClient(() => ({
      output: { message: { role: "assistant", content: [{ text: '{"a":' }, { text: "1}" }] } },
      stopReason: "end_turn",
      usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 },
      metrics: { latencyMs: 10 },
      $metadata: {},
    }));
    const p = createBedrockProvider(
      { ...base, provider: "bedrock", model: "anthropic.claude-3-haiku-20240307-v1:0", region: "eu-west-1" },
      { client: m.client }
    );
    const res = await p.complete({
      system: "sys",
      messages: [{ role: "user", content: "hello" }],
      maxTokens: 300,
      temperature: 0,
      responseFormat: "json",
    });
    const input = m.inputs[0] as Record<string, unknown>;
    assert.equal(input.modelId, "anthropic.claude-3-haiku-20240307-v1:0");
    assert.deepEqual(input.messages, [{ role: "user", content: [{ text: "hello" }] }]);
    assert.deepEqual(input.inferenceConfig, { maxTokens: 300, temperature: 0 });
    const system = input.system as { text: string }[];
    assert.ok(system[0].text.startsWith("sys"));
    assert.match(system[0].text, /single JSON object/);
    assert.equal(res.text, '{"a":1}');
    assert.equal(res.provider, "bedrock");
    assert.equal(res.finishReason, "end_turn");
    assert.deepEqual(res.usage, { inputTokens: 20, outputTokens: 5, totalTokens: 25 });
  });

  it("requires a model id and never needs an API key", () => {
    assert.throws(() => createBedrockProvider({ ...base, provider: "bedrock" }), LlmConfigError);
    assert.doesNotThrow(() =>
      createBedrockProvider({ ...base, provider: "bedrock", model: "amazon.nova-lite-v1:0" }, { client: { send: async () => ({}) as never } })
    );
  });

  it("maps Bedrock exceptions to typed errors and retries throttling", async () => {
    assert.equal(mapBedrockError({ name: "ThrottlingException", message: "slow" }).code, "rate_limit");
    assert.equal(mapBedrockError({ name: "AccessDeniedException", message: "no" }).code, "auth");
    assert.equal(mapBedrockError({ name: "ValidationException", message: "bad" }).code, "bad_request");
    assert.equal(mapBedrockError({ name: "ResourceNotFoundException", message: "?" }).code, "not_found");
    assert.equal(mapBedrockError({ name: "ModelTimeoutException", message: "t" }).code, "timeout");
    assert.equal(mapBedrockError({ name: "ServiceUnavailableException", message: "s" }).code, "server");
    assert.equal(mapBedrockError({ name: "Weird", $metadata: { httpStatusCode: 503 } }).code, "server");

    let n = 0;
    const m = mockClient(() => {
      n += 1;
      if (n < 3) throw Object.assign(new Error("Too many requests"), { name: "ThrottlingException" });
      return { output: { message: { role: "assistant", content: [{ text: "ok" }] } }, usage: {} };
    });
    const p = createBedrockProvider(
      { ...base, provider: "bedrock", model: "m", maxRetries: 3 },
      { client: m.client, retry: noSleep }
    );
    assert.equal((await p.complete({ messages: [{ role: "user", content: "x" }] })).text, "ok");
    assert.equal(n, 3);

    const denied = mockClient(() => {
      throw Object.assign(new Error("not authorized to perform bedrock:InvokeModel"), { name: "AccessDeniedException" });
    });
    const p2 = createBedrockProvider(
      { ...base, provider: "bedrock", model: "m", maxRetries: 3 },
      { client: denied.client, retry: noSleep }
    );
    await assert.rejects(p2.complete({ messages: [{ role: "user", content: "x" }] }), { code: "auth" });
    assert.equal(denied.inputs.length, 1, "access denied is not retried");
  });
});

describe("provider registry", () => {
  it("lists built-ins and returns null for provider none", () => {
    const ids = listLlmProviders().map((p) => p.id);
    for (const id of ["none", "bedrock", "openai", "openrouter"]) assert.ok(ids.includes(id));
    assert.equal(createLlmProvider({ ...base, provider: "none" }), null);
    assert.throws(() => createLlmProvider({ ...base, provider: "nope" }), LlmConfigError);
  });

  it("accepts new providers through registerLlmProvider", async () => {
    registerLlmProvider(
      { id: "echo-test", label: "Echo", requiresApiKey: false, supportsBaseUrl: false, supportsRegion: false },
      (c) => ({
        id: "echo-test",
        model: c.model ?? "echo",
        complete: async (r) => ({ text: r.messages[0].content, usage: {}, model: "echo", provider: "echo-test" }),
      })
    );
    const p = createLlmProvider({ ...base, provider: "echo-test" });
    assert.equal((await p!.complete({ messages: [{ role: "user", content: "ping" }] })).text, "ping");
    assert.throws(
      () => registerLlmProvider({ id: "none", label: "x", requiresApiKey: false, supportsBaseUrl: false, supportsRegion: false }, () => null as never),
      LlmConfigError
    );
  });
});
