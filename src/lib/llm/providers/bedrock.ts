/**
 * AWS Bedrock via the Converse API. Credentials come from the default AWS
 * credential chain of the Sightline host (in-account role, task role, env,
 * profile) — never from a customer's assumed scan role and never from a
 * stored API key. Needs bedrock:InvokeModel on the configured model only
 * (optional IAM, off by default in CFN/TF).
 */

import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ConverseCommandInput,
  type ConverseCommandOutput,
} from "@aws-sdk/client-bedrock-runtime";
import { LlmConfigError, LlmError, type LlmErrorCode } from "../errors";
import { withRetry, type RetryOptions } from "../retry";
import type {
  LlmCompleteRequest,
  LlmCompleteResult,
  LlmConfig,
  LlmProvider,
  LlmProviderInfo,
} from "../types";
import { awsConfig } from "@/lib/aws/endpoint";

export const BEDROCK_DEFAULT_REGION = "eu-west-1";

export const bedrockInfo: LlmProviderInfo = {
  id: "bedrock",
  label: "AWS Bedrock (Converse API, AWS credential chain)",
  requiresApiKey: false,
  supportsBaseUrl: false,
  supportsRegion: true,
};

/** Minimal client surface so tests can inject a mock. */
export interface ConverseClient {
  send(command: ConverseCommand, options?: { abortSignal?: AbortSignal }): Promise<ConverseCommandOutput>;
}

const ERROR_CODES: Record<string, LlmErrorCode> = {
  ThrottlingException: "rate_limit",
  ServiceQuotaExceededException: "rate_limit",
  TooManyRequestsException: "rate_limit",
  AccessDeniedException: "auth",
  UnrecognizedClientException: "auth",
  ExpiredTokenException: "auth",
  CredentialsProviderError: "auth",
  ValidationException: "bad_request",
  ResourceNotFoundException: "not_found",
  ModelTimeoutException: "timeout",
  TimeoutError: "timeout",
  ModelNotReadyException: "server",
  ServiceUnavailableException: "server",
  InternalServerException: "server",
  ModelErrorException: "server",
};

export function mapBedrockError(err: unknown): LlmError {
  if (err instanceof LlmError) return err;
  const e = err as { name?: string; message?: string; $metadata?: { httpStatusCode?: number } };
  const name = e?.name ?? "";
  const status = e?.$metadata?.httpStatusCode;
  let code: LlmErrorCode | undefined = ERROR_CODES[name];
  if (!code && name === "AbortError") code = "timeout";
  if (!code && status) {
    code = status === 429 ? "rate_limit" : status >= 500 ? "server" : status === 403 ? "auth" : "bad_request";
  }
  return new LlmError(code ?? "network", `bedrock ${name || "error"}: ${e?.message ?? String(err)}`, {
    status,
    provider: "bedrock",
  });
}

export class BedrockProvider implements LlmProvider {
  readonly id = "bedrock" as const;
  readonly model: string;
  private readonly client: ConverseClient;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retry?: Omit<RetryOptions, "maxRetries">;

  constructor(opts: {
    model: string;
    client: ConverseClient;
    timeoutMs: number;
    maxRetries: number;
    retry?: Omit<RetryOptions, "maxRetries">;
  }) {
    this.model = opts.model;
    this.client = opts.client;
    this.timeoutMs = opts.timeoutMs;
    this.maxRetries = opts.maxRetries;
    this.retry = opts.retry;
  }

  buildInput(req: LlmCompleteRequest): ConverseCommandInput {
    let system = req.system ?? "";
    if (req.responseFormat === "json") {
      // Converse has no generic JSON mode; enforce via instruction (output is validated anyway).
      system = `${system}\n\nRespond with a single JSON object only. No prose, no code fences.`.trim();
    }
    return {
      modelId: this.model,
      ...(system ? { system: [{ text: system }] } : {}),
      messages: req.messages.map((m) => ({ role: m.role, content: [{ text: m.content }] })),
      inferenceConfig: {
        maxTokens: req.maxTokens ?? 800,
        temperature: req.temperature ?? 0.2,
      },
    };
  }

  async complete(req: LlmCompleteRequest): Promise<LlmCompleteResult> {
    const input = this.buildInput(req);
    return withRetry(
      async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        const onAbort = () => controller.abort();
        req.signal?.addEventListener("abort", onAbort, { once: true });
        let out: ConverseCommandOutput;
        try {
          out = await this.client.send(new ConverseCommand(input), { abortSignal: controller.signal });
        } catch (err) {
          if (controller.signal.aborted) {
            throw new LlmError("timeout", `bedrock request timed out after ${this.timeoutMs}ms`, {
              provider: "bedrock",
            });
          }
          throw mapBedrockError(err);
        } finally {
          clearTimeout(timer);
          req.signal?.removeEventListener("abort", onAbort);
        }
        const text = (out.output?.message?.content ?? [])
          .map((c) => ("text" in c && typeof c.text === "string" ? c.text : ""))
          .join("");
        if (!text) {
          throw new LlmError("invalid_response", "bedrock response had no text content", {
            provider: "bedrock",
          });
        }
        return {
          text,
          model: this.model,
          provider: "bedrock",
          finishReason: out.stopReason,
          usage: {
            inputTokens: out.usage?.inputTokens,
            outputTokens: out.usage?.outputTokens,
            totalTokens: out.usage?.totalTokens,
          },
        };
      },
      { maxRetries: this.maxRetries, ...(this.retry ?? {}) }
    );
  }
}

export function createBedrockProvider(
  config: LlmConfig,
  deps: { client?: ConverseClient; retry?: Omit<RetryOptions, "maxRetries"> } = {}
): BedrockProvider {
  if (!config.model) {
    throw new LlmConfigError(
      "bedrock provider needs SIGHTLINE_LLM_MODEL (a Bedrock model or inference profile id, e.g. anthropic.claude-3-haiku-20240307-v1:0)."
    );
  }
  const region =
    config.region || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || BEDROCK_DEFAULT_REGION;
  const client =
    deps.client ??
    // Default credential chain; SDK retries off because withRetry owns backoff.
    new BedrockRuntimeClient(awsConfig({ region, maxAttempts: 1 }));
  return new BedrockProvider({
    model: config.model,
    client,
    timeoutMs: config.timeoutMs,
    maxRetries: config.maxRetries,
    retry: deps.retry,
  });
}
