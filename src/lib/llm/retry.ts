/**
 * Retry with exponential backoff + jitter for retryable LLM errors
 * (429 / 5xx / timeouts / network). Honours Retry-After (capped).
 */

import { LlmError } from "./errors";

export interface RetryOptions {
  /** Retries after the first attempt (0 = no retries). */
  maxRetries: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function backoffDelay(
  attempt: number,
  opts: Pick<RetryOptions, "baseDelayMs" | "maxDelayMs" | "random">,
  retryAfterMs?: number
): number {
  const base = opts.baseDelayMs ?? 500;
  const max = opts.maxDelayMs ?? 8000;
  if (retryAfterMs !== undefined && retryAfterMs >= 0) return Math.min(retryAfterMs, max);
  const exp = base * 2 ** attempt;
  const jitter = (opts.random ?? Math.random)() * base;
  return Math.min(exp + jitter, max);
}

export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions): Promise<T> {
  const sleep = opts.sleep ?? defaultSleep;
  let attempt = 0;
  for (;;) {
    try {
      return await fn(attempt);
    } catch (err) {
      const retryable = err instanceof LlmError && err.retryable;
      if (!retryable || attempt >= opts.maxRetries) throw err;
      await sleep(backoffDelay(attempt, opts, (err as LlmError).retryAfterMs));
      attempt += 1;
    }
  }
}

/** Parse Retry-After (seconds or HTTP date) → ms. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}
