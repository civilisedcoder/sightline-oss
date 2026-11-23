/**
 * OpenAI Chat Completions over plain fetch. Works with OpenAI, OpenRouter and
 * any OpenAI-compatible endpoint (Azure OpenAI proxies, Ollama, vLLM, LiteLLM…).
 * The API key is only ever placed in the Authorization header.
 */

import { LlmError, codeForStatus, sanitiseErrorText } from "../errors";
import { parseRetryAfter, withRetry, type RetryOptions } from "../retry";
import type {
  LlmCompleteRequest,
  LlmCompleteResult,
  LlmProvider,
  LlmProviderId,
} from "../types";

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface OpenAiCompatibleOptions {
  id: LlmProviderId;
  baseUrl: string;
  model: string;
  apiKey?: string;
  extraHeaders?: Record<string, string>;
  timeoutMs: number;
  maxRetries: number;
  /** Whether to send response_format {type: json_object} for JSON requests. */
  nativeJsonMode?: boolean;
  fetch?: FetchLike;
  retry?: Omit<RetryOptions, "maxRetries">;
}

interface ChatCompletionResponse {
  model?: string;
  choices?: { message?: { content?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  error?: { message?: string };
}

export function chatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly id: LlmProviderId;
  readonly model: string;
  private readonly opts: OpenAiCompatibleOptions;

  constructor(opts: OpenAiCompatibleOptions) {
    this.id = opts.id;
    this.model = opts.model;
    this.opts = opts;
  }

  buildBody(req: LlmCompleteRequest): Record<string, unknown> {
    const messages: { role: string; content: string }[] = [];
    if (req.system) messages.push({ role: "system", content: req.system });
    for (const m of req.messages) messages.push({ role: m.role, content: m.content });
    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      max_tokens: req.maxTokens ?? 800,
      temperature: req.temperature ?? 0.2,
    };
    if (req.responseFormat === "json" && this.opts.nativeJsonMode !== false) {
      body.response_format = { type: "json_object" };
    }
    return body;
  }

  async complete(req: LlmCompleteRequest): Promise<LlmCompleteResult> {
    const doFetch: FetchLike = this.opts.fetch ?? ((i, init) => fetch(i, init));
    const url = chatCompletionsUrl(this.opts.baseUrl);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(this.opts.extraHeaders ?? {}),
    };
    if (this.opts.apiKey) headers.Authorization = `Bearer ${this.opts.apiKey}`;
    const payload = JSON.stringify(this.buildBody(req));

    return withRetry(
      async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs);
        const onAbort = () => controller.abort();
        req.signal?.addEventListener("abort", onAbort, { once: true });
        let res: Response;
        try {
          res = await doFetch(url, {
            method: "POST",
            headers,
            body: payload,
            signal: controller.signal,
          });
        } catch (err) {
          if (controller.signal.aborted) {
            throw new LlmError(
              "timeout",
              req.signal?.aborted
                ? `${this.id} request aborted`
                : `${this.id} request timed out after ${this.opts.timeoutMs}ms`,
              { provider: this.id }
            );
          }
          throw new LlmError(
            "network",
            `${this.id} network error: ${err instanceof Error ? err.message : String(err)}`,
            { provider: this.id }
          );
        } finally {
          clearTimeout(timer);
          req.signal?.removeEventListener("abort", onAbort);
        }

        if (!res.ok) {
          let detail = "";
          try {
            const data = (await res.json()) as ChatCompletionResponse;
            detail = data?.error?.message ?? "";
          } catch {
            // Non-JSON error body: ignore (never echo raw bodies).
          }
          throw new LlmError(
            codeForStatus(res.status),
            `${this.id} HTTP ${res.status}${detail ? `: ${sanitiseErrorText(detail, [this.opts.apiKey])}` : ""}`,
            {
              status: res.status,
              provider: this.id,
              retryAfterMs: parseRetryAfter(res.headers.get("retry-after")),
            }
          );
        }

        let data: ChatCompletionResponse;
        try {
          data = (await res.json()) as ChatCompletionResponse;
        } catch {
          throw new LlmError("invalid_response", `${this.id} returned non-JSON response`, {
            provider: this.id,
          });
        }
        const choice = data.choices?.[0];
        const text = choice?.message?.content;
        if (typeof text !== "string") {
          throw new LlmError("invalid_response", `${this.id} response had no message content`, {
            provider: this.id,
          });
        }
        return {
          text,
          model: data.model ?? this.model,
          provider: this.id,
          finishReason: choice?.finish_reason,
          usage: {
            inputTokens: data.usage?.prompt_tokens,
            outputTokens: data.usage?.completion_tokens,
            totalTokens: data.usage?.total_tokens,
          },
        };
      },
      { maxRetries: this.opts.maxRetries, ...(this.opts.retry ?? {}) }
    );
  }
}
