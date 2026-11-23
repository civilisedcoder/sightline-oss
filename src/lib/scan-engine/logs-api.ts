/**
 * Minimal read-only CloudWatch Logs client (public JSON 1.1 API, SigV4).
 * Only DescribeLogGroups, ListTagsForResource and the Logs Insights query
 * calls (StartQuery / GetQueryResults / StopQuery: they read log events and
 * can't change a log group) are implemented, so this client can't change anything. It exists because the scanner doesn't bundle
 * @aws-sdk/client-cloudwatch-logs yet; swapping to that client is a drop-in change.
 */
import { createHash, createHmac, type Hash, type Hmac } from "node:crypto";
import { SignatureV4 } from "@smithy/signature-v4";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import type { AwsCredentialProvider } from "./types";
import { localAwsEndpoint } from "@/lib/aws/endpoint";

export interface LogGroupInfo {
  logGroupName?: string;
  arn?: string;
  creationTime?: number;
  retentionInDays?: number;
  storedBytes?: number;
  logGroupClass?: string;
}

export interface LogsApi {
  describeLogGroups(nextToken?: string): Promise<{ logGroups: LogGroupInfo[]; nextToken?: string }>;
  listTags(resourceArn: string): Promise<Record<string, string>>;
}

/** Logs Insights queries (read log events; can't change a log group). */
export interface LogsInsightsApi {
  startQuery(input: { logGroupNames: string[]; startTime: number; endTime: number; queryString: string; limit?: number }): Promise<string>;
  getQueryResults(queryId: string): Promise<LogsQueryResults>;
  stopQuery(queryId: string): Promise<void>;
}

export interface LogsQueryResults {
  status: string;
  results: { field?: string; value?: string }[][];
  statistics?: { recordsMatched?: number; recordsScanned?: number; bytesScanned?: number };
}

type Bytes = string | Uint8Array | ArrayBuffer | ArrayBufferView;
const toBuf = (d: Bytes) => (typeof d === "string" ? Buffer.from(d) : d instanceof ArrayBuffer ? Buffer.from(new Uint8Array(d)) : Buffer.from(d.buffer, d.byteOffset, d.byteLength));

class Sha256 {
  private h: Hash | Hmac;
  constructor(private secret?: Bytes) {
    this.h = this.make();
  }
  private make() {
    return this.secret === undefined ? createHash("sha256") : createHmac("sha256", toBuf(this.secret));
  }
  update(d: Bytes) {
    this.h.update(toBuf(d));
  }
  async digest() {
    return new Uint8Array(this.h.digest());
  }
  reset() {
    this.h = this.make();
  }
}

export class LogsApiError extends Error {
  constructor(name: string, message: string, readonly status: number) {
    super(message);
    this.name = name;
  }
}

const READ_ONLY_TARGETS = new Set(["DescribeLogGroups", "ListTagsForResource", "StartQuery", "GetQueryResults", "StopQuery"]);

export function logsApi(region: string, credentials?: AwsCredentialProvider, fetcher: typeof fetch = fetch): LogsApi & LogsInsightsApi {
  if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) throw new Error(`invalid region ${region}`);
  const local = localAwsEndpoint();
  const host = local ? new URL(local).host : `logs.${region}.amazonaws.com`;
  const origin = local ?? `https://${host}`;
  const signer = new SignatureV4({ service: "logs", region, sha256: Sha256 as never, credentials: credentials ?? defaultProvider() });
  async function call<T>(target: string, body: unknown): Promise<T> {
    if (!READ_ONLY_TARGETS.has(target)) throw new Error(`${target} is not a read-only Logs action`);
    const payload = JSON.stringify(body);
    const signed = (await signer.sign({
      method: "POST",
      protocol: origin.startsWith("http:") ? "http:" : "https:",
      hostname: host,
      path: "/",
      query: {},
      headers: { host, "content-type": "application/x-amz-json-1.1", "x-amz-target": `Logs_20140328.${target}` },
      body: payload,
    } as never)) as unknown as { headers: Record<string, string> };
    const res = await fetcher(`${origin}/`, { method: "POST", headers: signed.headers, body: payload });
    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      const type = String(json.__type ?? "LogsError").split("#").pop()!;
      throw new LogsApiError(type, String(json.message ?? json.Message ?? `CloudWatch Logs returned ${res.status}`), res.status);
    }
    return json as T;
  }
  return {
    async describeLogGroups(nextToken) {
      const r = await call<{ logGroups?: LogGroupInfo[]; nextToken?: string }>("DescribeLogGroups", { limit: 50, ...(nextToken ? { nextToken } : {}) });
      return { logGroups: r.logGroups ?? [], nextToken: r.nextToken };
    },
    async listTags(resourceArn) {
      return (await call<{ tags?: Record<string, string> }>("ListTagsForResource", { resourceArn })).tags ?? {};
    },
    async startQuery(input) {
      const r = await call<{ queryId?: string }>("StartQuery", input);
      if (!r.queryId) throw new LogsApiError("LogsError", "StartQuery returned no query id", 500);
      return r.queryId;
    },
    async getQueryResults(queryId) {
      const r = await call<{ status?: string; results?: LogsQueryResults["results"]; statistics?: LogsQueryResults["statistics"] }>("GetQueryResults", { queryId });
      return { status: r.status ?? "Unknown", results: r.results ?? [], statistics: r.statistics };
    },
    async stopQuery(queryId) {
      await call("StopQuery", { queryId });
    },
  };
}
