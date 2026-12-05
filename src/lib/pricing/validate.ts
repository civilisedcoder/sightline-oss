/**
 * Minimal schema checks for fetched payloads (feed, manifest, AWS region
 * index, GitHub release). Every external document is validated before use;
 * anything unexpected is rejected, never coerced.
 */
export class SchemaError extends Error {}

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function obj(v: unknown, what: string): Record<string, unknown> {
  if (!isObj(v)) throw new SchemaError(`${what} must be an object`);
  return v;
}

export function str(v: unknown, what: string, opts: { max?: number; re?: RegExp; optional?: boolean } = {}): string {
  if (v === undefined && opts.optional) return "";
  if (typeof v !== "string" || v.length === 0 || v.length > (opts.max ?? 200)) throw new SchemaError(`${what} must be a string of 1-${opts.max ?? 200} characters`);
  if (opts.re && !opts.re.test(v)) throw new SchemaError(`${what} has an invalid format`);
  return v;
}

export function num(v: unknown, what: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new SchemaError(`${what} must be a number between ${min} and ${max}`);
  return v;
}

export function arr(v: unknown, what: string, max: number): unknown[] {
  if (!Array.isArray(v) || v.length > max) throw new SchemaError(`${what} must be an array of at most ${max} items`);
  return v;
}

export const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const HTTPS_RE = /^https:\/\/[a-z0-9.-]+(:\d+)?(\/[^\s]*)?$/i;
export const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
