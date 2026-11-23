/**
 * Read-only Athena runner for CUR queries. Uses only
 * StartQueryExecution / GetQueryExecution / GetQueryResults / StopQueryExecution
 * in the customer-deployed workgroup (which pins the results location).
 */
import {
  AthenaClient,
  GetQueryExecutionCommand,
  GetQueryResultsCommand,
  StartQueryExecutionCommand,
  StopQueryExecutionCommand,
} from "@aws-sdk/client-athena";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import type { BuiltQuery } from "./cur-sql";
import { awsConfig } from "@/lib/aws/endpoint";

export const ATHENA_ACTIONS = [
  "athena:StartQueryExecution",
  "athena:GetQueryExecution",
  "athena:GetQueryResults",
  "athena:StopQueryExecution",
  "athena:GetWorkGroup",
  "glue:GetDatabase",
  "glue:GetTable",
  "glue:GetPartitions",
  "s3:GetObject",
  "s3:ListBucket",
  "s3:GetBucketLocation",
] as const;

export interface AthenaLike {
  send(cmd: unknown): Promise<unknown>;
}

export interface AthenaRunOptions {
  workgroup: string;
  region: string;
  credentials?: AwsCredentialProvider;
  client?: AthenaLike;
  timeoutMs?: number;
  pollMs?: number;
  maxRows?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface AthenaRows {
  columns: string[];
  rows: (string | null)[][];
  bytesScanned?: number;
}

export class AthenaQueryError extends Error {}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function runAthenaQuery(q: BuiltQuery, opts: AthenaRunOptions): Promise<AthenaRows> {
  const client: AthenaLike =
    opts.client ?? new AthenaClient(awsConfig(opts.credentials ? { region: opts.region, credentials: opts.credentials } : { region: opts.region }));
  const sleep = opts.sleep ?? defaultSleep;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const pollMs = opts.pollMs ?? 750;
  const maxRows = opts.maxRows ?? 50_000;

  const started = (await client.send(
    new StartQueryExecutionCommand({
      QueryString: q.sql,
      WorkGroup: opts.workgroup,
      ...(q.parameters.length ? { ExecutionParameters: q.parameters } : {}),
    })
  )) as { QueryExecutionId?: string };
  const id = started.QueryExecutionId;
  if (!id) throw new AthenaQueryError("Athena did not return a query id");

  const deadline = Date.now() + timeoutMs;
  let bytesScanned: number | undefined;
  for (;;) {
    const ex = (await client.send(new GetQueryExecutionCommand({ QueryExecutionId: id }))) as {
      QueryExecution?: { Status?: { State?: string; StateChangeReason?: string }; Statistics?: { DataScannedInBytes?: number } };
    };
    const state = ex.QueryExecution?.Status?.State;
    bytesScanned = ex.QueryExecution?.Statistics?.DataScannedInBytes;
    if (state === "SUCCEEDED") break;
    if (state === "FAILED" || state === "CANCELLED") {
      throw new AthenaQueryError(`Athena query ${state.toLowerCase()}: ${ex.QueryExecution?.Status?.StateChangeReason ?? "no reason given"}`);
    }
    if (Date.now() > deadline) {
      await client.send(new StopQueryExecutionCommand({ QueryExecutionId: id })).catch(() => undefined);
      throw new AthenaQueryError("Athena query timed out");
    }
    await sleep(pollMs);
  }

  const out: (string | null)[][] = [];
  let columns: string[] = [];
  let token: string | undefined;
  let first = true;
  do {
    const page = (await client.send(new GetQueryResultsCommand({ QueryExecutionId: id, NextToken: token, MaxResults: 1000 }))) as {
      ResultSet?: { Rows?: { Data?: { VarCharValue?: string }[] }[]; ResultSetMetadata?: { ColumnInfo?: { Name?: string }[] } };
      NextToken?: string;
    };
    if (first) columns = (page.ResultSet?.ResultSetMetadata?.ColumnInfo ?? []).map((c) => c.Name ?? "");
    const rows = page.ResultSet?.Rows ?? [];
    // First row of the first page is the header row.
    for (const [i, r] of rows.entries()) {
      if (first && i === 0) continue;
      out.push((r.Data ?? []).map((d) => d.VarCharValue ?? null));
    }
    first = false;
    token = page.NextToken;
    if (out.length > maxRows) throw new AthenaQueryError(`Result exceeded ${maxRows} rows; narrow the date range or filters`);
  } while (token);
  return { columns, rows: out, bytesScanned };
}
