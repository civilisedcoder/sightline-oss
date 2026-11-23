import { ConfigError } from "@/lib/platform/config-error";

/** Error from a business-metric import (status = HTTP status to return). Thrown by the ee metric importers. */
export class MetricImportError extends Error {
  constructor(
    message: string,
    readonly status = 502
  ) {
    super(message);
  }
}

export interface ImportHttpInit {
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  redirect: "error";
  signal: AbortSignal;
}
export type ImportFetcher = (url: string, init: ImportHttpInit) => Promise<{ ok: boolean; status: number; text(): Promise<string>; headers?: { get(name: string): string | null } }>;

export class MetricConnectionError extends ConfigError {
  constructor(
    message: string,
    readonly httpStatus = 400
  ) {
    super(message);
  }
}
