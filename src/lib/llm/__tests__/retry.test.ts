import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createOpenAiProvider } from "@/lib/llm/providers/openai";
import { backoffDelay, parseRetryAfter, withRetry } from "@/lib/llm/retry";
import { LlmError, sanitiseErrorText } from "@/lib/llm/errors";
import type { LlmConfig } from "@/lib/llm/types";

const cfg: LlmConfig = { provider: "openai", apiKey: "sk-test-abcdefgh1234", timeoutMs: 5000, maxRetries: 2 };
const ok = () =>
  new Response(JSON.stringify({ choices: [{ message: { content: "done" } }], usage: {} }), { status: 200 });
const err = (status: number, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify({ error: { message: "nope" } }), { status, headers });

function sequence(steps: (() => Response | Promise<Response>)[]) {
  let i = 0;
  return {
    fetch: async () => steps[Math.min(i++, steps.length - 1)](),
    calls: () => i,
  };
}

describe("retries with backoff", () => {
  it("retries 429 then succeeds, honouring Retry-After", async () => {
    const delays: number[] = [];
    const s = sequence([err(429, { "retry-after": "2" }), ok]);
    const p = createOpenAiProvider(cfg, { fetch: s.fetch, retry: { sleep: async (ms) => void delays.push(ms) } });
    const res = await p.complete({ messages: [{ role: "user", content: "x" }] });
    assert.equal(res.text, "done");
    assert.equal(s.calls(), 2);
    assert.deepEqual(delays, [2000]);
  });

  it("retries 5xx with exponential backoff and gives up after maxRetries", async () => {
    const delays: number[] = [];
    const s = sequence([err(500), err(502), err(503), ok]);
    const p = createOpenAiProvider(cfg, {
      fetch: s.fetch,
      retry: { sleep: async (ms) => void delays.push(ms), random: () => 0, baseDelayMs: 100 },
    });
    await assert.rejects(p.complete({ messages: [{ role: "user", content: "x" }] }), (e: unknown) => {
      assert.ok(e instanceof LlmError);
      assert.equal(e.code, "server");
      assert.equal(e.status, 503);
      return true;
    });
    assert.equal(s.calls(), 3, "1 attempt + 2 retries");
    assert.deepEqual(delays, [100, 200]);
  });

  it("does not retry 400 / 401", async () => {
    for (const status of [400, 401]) {
      const s = sequence([err(status), ok]);
      const p = createOpenAiProvider(cfg, { fetch: s.fetch, retry: { sleep: async () => {} } });
      await assert.rejects(p.complete({ messages: [{ role: "user", content: "x" }] }));
      assert.equal(s.calls(), 1);
    }
  });

  it("times out slow requests (typed timeout error, retried)", async () => {
    let calls = 0;
    const hang = async (_url: string, init: RequestInit) => {
      calls += 1;
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    };
    const p = createOpenAiProvider({ ...cfg, timeoutMs: 20, maxRetries: 1 }, { fetch: hang, retry: { sleep: async () => {} } });
    await assert.rejects(p.complete({ messages: [{ role: "user", content: "x" }] }), { code: "timeout" });
    assert.equal(calls, 2);
  });

  it("maps network failures to retryable network errors", async () => {
    let calls = 0;
    const boom = async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("fetch failed");
      return ok();
    };
    const p = createOpenAiProvider(cfg, { fetch: boom, retry: { sleep: async () => {} } });
    assert.equal((await p.complete({ messages: [{ role: "user", content: "x" }] })).text, "done");
    assert.equal(calls, 2);
  });

  it("helpers: backoff cap, Retry-After parsing, generic withRetry", async () => {
    assert.equal(backoffDelay(10, { baseDelayMs: 500, maxDelayMs: 8000, random: () => 0 }), 8000);
    assert.equal(backoffDelay(0, { maxDelayMs: 8000 }, 60_000), 8000);
    assert.equal(parseRetryAfter("1.5"), 1500);
    assert.equal(parseRetryAfter(new Date(Date.now() + 3000).toUTCString(), Date.now()) !== undefined, true);
    assert.equal(parseRetryAfter(null), undefined);
    let n = 0;
    const v = await withRetry(
      async () => {
        n += 1;
        if (n < 2) throw new LlmError("rate_limit", "slow");
        return 42;
      },
      { maxRetries: 3, sleep: async () => {} }
    );
    assert.equal(v, 42);
  });

  it("sanitises keys and bearer tokens out of error text", () => {
    const t = sanitiseErrorText("bad key sk-proj-ABCDEF123456 Bearer abc.def AKIAABCDEFGHIJKLMNOP mysecret", ["mysecret"]);
    assert.ok(!t.includes("ABCDEF123456"));
    assert.ok(!t.includes("abc.def"));
    assert.ok(!t.includes("AKIAABCDEFGHIJKLMNOP"));
    assert.ok(!t.includes("mysecret"));
  });
});
