/**
 * Typed LLM errors. Messages are sanitised: they never contain prompts,
 * API keys or bearer tokens.
 */

export type LlmErrorCode =
  | "disabled"
  | "config"
  | "auth"
  | "rate_limit"
  | "timeout"
  | "bad_request"
  | "not_found"
  | "server"
  | "network"
  | "invalid_response";

const RETRYABLE: ReadonlySet<LlmErrorCode> = new Set([
  "rate_limit",
  "timeout",
  "server",
  "network",
]);

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly status?: number;
  readonly provider?: string;
  readonly retryable: boolean;
  /** Server-suggested delay (Retry-After), ms. */
  readonly retryAfterMs?: number;

  constructor(
    code: LlmErrorCode,
    message: string,
    opts: { status?: number; provider?: string; retryAfterMs?: number; cause?: unknown } = {}
  ) {
    super(sanitiseErrorText(message));
    this.name = "LlmError";
    this.code = code;
    this.status = opts.status;
    this.provider = opts.provider;
    this.retryable = RETRYABLE.has(code);
    this.retryAfterMs = opts.retryAfterMs;
  }
}

/** Raised when SIGHTLINE_LLM_PROVIDER is `none` (the default). */
export class LlmDisabledError extends LlmError {
  constructor() {
    super(
      "disabled",
      "AI layer is disabled. Set SIGHTLINE_LLM_PROVIDER (bedrock | openai | openrouter) or configure it at /settings."
    );
    this.name = "LlmDisabledError";
  }
}

export class LlmConfigError extends LlmError {
  /** Mapped to 400 by route helpers (see platform/config-error). */
  readonly configError = true;
  constructor(message: string) {
    super("config", message);
    this.name = "LlmConfigError";
  }
}

/** HTTP status → error code (OpenAI-compatible APIs). */
export function codeForStatus(status: number): LlmErrorCode {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "not_found";
  if (status === 408) return "timeout";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "server";
  return "bad_request";
}

/**
 * Remove anything key-like from provider error text before it is surfaced.
 * Provider errors can echo (partially masked) keys; we never pass them on.
 */
export function sanitiseErrorText(text: string, secrets: (string | undefined)[] = []): string {
  let out = String(text ?? "");
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.split(s).join("[redacted]");
  }
  out = out
    .replace(/\b(sk|rk|pk)-[A-Za-z0-9_\-*.]{6,}/g, "[redacted-key]")
    .replace(/\bBearer\s+[A-Za-z0-9._\-~+/]+=*/gi, "Bearer [redacted]")
    .replace(/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, "[redacted-aws-key]");
  return out.length > 300 ? `${out.slice(0, 300)}…` : out;
}
