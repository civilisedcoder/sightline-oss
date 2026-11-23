/**
 * Flow-log readers (read-only). Each returns rows aggregated per ENI × source
 * × destination (+ v5 direction / AWS service / traffic path when present):
 *
 * - athena:        one GROUP BY query on the customer's flow-log table (scales to any volume)
 * - logs-insights: one `parse | stats` query per log format on the flow log groups
 * - s3:            reads the delivered .log.gz objects directly (small accounts; capped)
 */
import { gunzipSync } from "node:zlib";
import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { awsConfig } from "@/lib/aws/endpoint";
import { runAthenaQuery, type AthenaLike } from "@/lib/cost-data/athena";
import { sqlStringLiteral, type BuiltQuery } from "@/lib/cost-data/cur-sql";
import { clientOpts } from "@/lib/scan-engine/aws-client";
import { logsApi, type LogsInsightsApi } from "@/lib/scan-engine/logs-api";
import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { ATHENA_IDENT_RE } from "./config";
import { DEFAULT_LOG_FORMAT, FlowAggregator, parseFlowLine, parseLogFormat } from "./parse";
import type { Topology } from "./topology";
import type { FlowAggregate, FlowReadResult, NetworkFlowConfig } from "./types";

export const ATHENA_FLOW_ROW_LIMIT = 20_000;
export const LOGS_INSIGHTS_ROW_LIMIT = 10_000;

export interface Window {
  start: string;
  end: string;
}
const sec = (d: string) => Math.floor(Date.parse(`${d}T00:00:00Z`) / 1000);

/* ── Athena ─────────────────────────────────────────────────────────────── */

const OPTIONAL_COLS = ["flow_direction", "pkt_src_aws_service", "pkt_dst_aws_service", "traffic_path"] as const;

/** Columns probe: SELECT * … LIMIT 0 returns the schema and scans nothing. */
export function buildFlowColumnsQuery(cfg: { database: string; table: string }): BuiltQuery {
  if (!ATHENA_IDENT_RE.test(cfg.database) || !ATHENA_IDENT_RE.test(cfg.table)) throw new Error("Flow log database/table name is not a valid identifier");
  return { sql: `SELECT * FROM "${cfg.database}"."${cfg.table}" LIMIT 0`, parameters: [] };
}

/** Aggregation query built only from known column names; dates and epochs are bound parameters. */
export function buildFlowAggregateQuery(cfg: Extract<NetworkFlowConfig, { source: "athena" }>, columns: string[], w: Window, limit = ATHENA_FLOW_ROW_LIMIT): { query: BuiltQuery; groupCols: string[] } {
  if (!ATHENA_IDENT_RE.test(cfg.database) || !ATHENA_IDENT_RE.test(cfg.table)) throw new Error("Flow log database/table name is not a valid identifier");
  const have = new Set(columns.map((c) => c.toLowerCase()));
  for (const req of ["interface_id", "srcaddr", "dstaddr", "bytes"]) if (!have.has(req)) throw new Error(`Flow log table has no ${req} column`);
  const groupCols = ["interface_id", "srcaddr", "dstaddr", ...OPTIONAL_COLS.filter((c) => have.has(c))];
  const params: string[] = [];
  const where: string[] = [];
  if (have.has("action")) where.push(`"action" = 'ACCEPT'`);
  if (have.has("log_status")) where.push(`"log_status" = 'OK'`);
  if (have.has("start")) {
    where.push(`"start" >= CAST(? AS BIGINT)`, `"start" < CAST(? AS BIGINT)`);
    params.push(sqlStringLiteral(String(sec(w.start))), sqlStringLiteral(String(sec(w.end))));
  }
  const endDay = new Date(Date.parse(`${w.end}T00:00:00Z`)).toISOString().slice(0, 10);
  const part = (fmt: (d: string) => string, expr: string) => {
    where.push(`${expr} >= ?`, `${expr} < ?`);
    params.push(sqlStringLiteral(fmt(w.start)), sqlStringLiteral(fmt(endDay)));
  };
  const slash = (d: string) => d.replace(/-/g, "/");
  if (cfg.partition === "dt-dash" && have.has("dt")) part((d) => d, `"dt"`);
  else if (cfg.partition === "dt-slash" && have.has("dt")) part(slash, `"dt"`);
  else if (cfg.partition === "day-slash" && have.has("day")) part(slash, `"day"`);
  else if (cfg.partition === "ymd" && have.has("year") && have.has("month") && have.has("day")) part((d) => d, `concat("year", '-', "month", '-', "day")`);
  else if (cfg.partition !== "none") throw new Error(`Partition style ${cfg.partition} needs columns the table doesn't have`);
  if (!where.length) throw new Error("Flow log table has no start column and no partition filter; refusing an unbounded scan");
  const sel = groupCols.map((c) => `CAST("${c}" AS VARCHAR) AS ${c}`);
  const sql = [
    `SELECT ${sel.join(", ")}, SUM("bytes") AS total_bytes`,
    `FROM "${cfg.database}"."${cfg.table}"`,
    `WHERE ${where.join("\n  AND ")}`,
    `GROUP BY ${groupCols.map((_, i) => i + 1).join(", ")}`,
    `ORDER BY total_bytes DESC`,
    `LIMIT ${Math.floor(limit)}`,
  ].join("\n");
  return { query: { sql, parameters: params }, groupCols };
}

function rowToAggregate(get: (c: string) => string | null | undefined): FlowAggregate | undefined {
  const v = (c: string) => {
    const x = get(c);
    return x === null || x === undefined || x === "" || x === "-" ? undefined : x;
  };
  const interfaceId = v("interface_id");
  const srcaddr = v("srcaddr");
  const dstaddr = v("dstaddr");
  const bytes = Number(v("total_bytes"));
  if (!interfaceId || !srcaddr || !dstaddr || !Number.isFinite(bytes)) return undefined;
  const dir = v("flow_direction");
  const tp = Number(v("traffic_path"));
  return {
    interfaceId,
    srcaddr,
    dstaddr,
    bytes,
    ...(dir === "ingress" || dir === "egress" ? { flowDirection: dir } : {}),
    ...(v("pkt_src_aws_service") ? { pktSrcService: v("pkt_src_aws_service") } : {}),
    ...(v("pkt_dst_aws_service") ? { pktDstService: v("pkt_dst_aws_service") } : {}),
    ...(Number.isInteger(tp) && tp > 0 ? { trafficPath: tp } : {}),
  };
}

export async function readAthenaFlows(
  cfg: Extract<NetworkFlowConfig, { source: "athena" }>,
  w: Window,
  opts: { credentials?: AwsCredentialProvider; athena?: AthenaLike; sleep?: (ms: number) => Promise<void>; timeoutMs?: number }
): Promise<FlowReadResult> {
  const run = { workgroup: cfg.workgroup, region: cfg.region, credentials: opts.credentials, client: opts.athena, sleep: opts.sleep, timeoutMs: opts.timeoutMs ?? 120_000 };
  const probe = await runAthenaQuery(buildFlowColumnsQuery(cfg), run);
  const columns = probe.columns.map((c) => c.toLowerCase());
  const { query, groupCols } = buildFlowAggregateQuery(cfg, columns, w);
  const res = await runAthenaQuery(query, { ...run, maxRows: ATHENA_FLOW_ROW_LIMIT + 1 });
  const idx = new Map(res.columns.map((c, i) => [c.toLowerCase(), i]));
  const rows = res.rows.map((r) => rowToAggregate((c) => r[idx.get(c) ?? -1])).filter((x): x is FlowAggregate => Boolean(x));
  const truncated = res.rows.length >= ATHENA_FLOW_ROW_LIMIT;
  return {
    rows,
    truncated,
    bytesScanned: (probe.bytesScanned ?? 0) + (res.bytesScanned ?? 0),
    fields: groupCols,
    warnings: truncated ? [`Only the ${ATHENA_FLOW_ROW_LIMIT.toLocaleString("en-GB")} largest flow aggregates were read; the long tail stays unattributed.`] : [],
  };
}

/* ── CloudWatch Logs Insights ───────────────────────────────────────────── */

export const LOGS_INSIGHTS_ACTIONS = ["logs:StartQuery", "logs:GetQueryResults", "logs:StopQuery"] as const;

/** `parse | filter | stats` for one flow log format. Field names are prefixed to avoid reserved words. */
export function buildInsightsQuery(fields: string[], limit = LOGS_INSIGHTS_ROW_LIMIT): { query: string; groupFields: string[] } {
  const f = (n: string) => `fl_${n}`;
  const groupFields = ["interface_id", "srcaddr", "dstaddr", ...OPTIONAL_COLS.filter((c) => fields.includes(c))];
  const filters = [...(fields.includes("action") ? [`${f("action")} = "ACCEPT"`] : []), ...(fields.includes("log_status") ? [`${f("log_status")} = "OK"`] : [])];
  const query = [
    `parse @message "${fields.map(() => "*").join(" ")}" as ${fields.map(f).join(", ")}`,
    ...(filters.length ? [`| filter ${filters.join(" and ")}`] : []),
    `| stats sum(${f("bytes")}) as total_bytes by ${groupFields.map(f).join(", ")}`,
    `| sort total_bytes desc`,
    `| limit ${limit}`,
  ].join("\n");
  return { query, groupFields };
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function readInsightsFlows(
  cfg: Extract<NetworkFlowConfig, { source: "logs-insights" }>,
  w: Window,
  topo: Topology,
  opts: { credentials?: AwsCredentialProvider; logs?: LogsInsightsApi; sleep?: (ms: number) => Promise<void>; timeoutMs?: number; pollMs?: number }
): Promise<FlowReadResult> {
  const api = opts.logs ?? logsApi(cfg.region, opts.credentials);
  const sleep = opts.sleep ?? defaultSleep;
  const warnings: string[] = [];
  // Group log groups by their flow log format (DescribeFlowLogs); unknown groups use the default format.
  const byFormat = new Map<string, string[]>();
  for (const g of cfg.logGroups) {
    const formats = [...new Set(topo.flowLogs.filter((f) => f.logGroupName === g).map((f) => f.logFormat ?? DEFAULT_LOG_FORMAT))];
    if (formats.length > 1) warnings.push(`Log group ${g} receives ${formats.length} flow log formats; only records matching the first are read.`);
    if (!formats.length) warnings.push(`No flow log in the scanned Regions delivers to ${g}; assuming the default format.`);
    const fmt = formats[0] ?? DEFAULT_LOG_FORMAT;
    byFormat.set(fmt, [...(byFormat.get(fmt) ?? []), g]);
  }
  const agg = new Map<string, FlowAggregate>();
  const allFields = new Set<string>();
  let truncated = false;
  let bytesScanned = 0;
  for (const [fmt, groups] of byFormat) {
    const fields = parseLogFormat(fmt);
    const { query, groupFields } = buildInsightsQuery(fields);
    groupFields.forEach((x) => allFields.add(x));
    const id = await api.startQuery({ logGroupNames: groups, startTime: sec(w.start), endTime: sec(w.end) - 1, queryString: query, limit: LOGS_INSIGHTS_ROW_LIMIT });
    const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
    for (;;) {
      const r = await api.getQueryResults(id);
      if (r.status === "Complete") {
        bytesScanned += r.statistics?.bytesScanned ?? 0;
        if (r.results.length >= LOGS_INSIGHTS_ROW_LIMIT) truncated = true;
        for (const row of r.results) {
          const m = new Map(row.map((c) => [c.field ?? "", c.value]));
          const a = rowToAggregate((c) => (c === "total_bytes" ? m.get("total_bytes") : m.get(`fl_${c}`)));
          if (!a) continue;
          const k = [a.interfaceId, a.srcaddr, a.dstaddr, a.flowDirection, a.pktSrcService, a.pktDstService, a.trafficPath].join("|");
          const cur = agg.get(k);
          if (cur) cur.bytes += a.bytes;
          else agg.set(k, a);
        }
        break;
      }
      if (["Failed", "Cancelled", "Timeout", "Unknown"].includes(r.status)) throw new Error(`Logs Insights query ${r.status.toLowerCase()} for ${groups.join(", ")}`);
      if (Date.now() > deadline) {
        await api.stopQuery(id).catch(() => undefined);
        throw new Error("Logs Insights query timed out; narrow the window or use the Athena source");
      }
      await sleep(opts.pollMs ?? 1000);
    }
  }
  if (truncated) warnings.push(`Logs Insights returned its ${LOGS_INSIGHTS_ROW_LIMIT.toLocaleString("en-GB")}-row maximum; the long tail stays unattributed (use the Athena source for full coverage).`);
  return { rows: [...agg.values()], truncated, bytesScanned, fields: [...allFields], warnings };
}

/* ── S3 (direct) ────────────────────────────────────────────────────────── */

export const S3_FLOW_ACTIONS = ["s3:ListBucket", "s3:GetObject"] as const;
type Sender = { send: (cmd: any) => Promise<any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
export const defaultFlowS3 = (r: string, c?: AwsCredentialProvider): Sender => new S3Client(awsConfig(clientOpts(r, c)));

export function s3DayPrefix(cfg: Extract<NetworkFlowConfig, { source: "s3" }>, accountId: string, region: string, day: string): string {
  const [y, m, d] = day.split("-");
  const root = cfg.prefix ? `${cfg.prefix}/` : "";
  return cfg.hive
    ? `${root}AWSLogs/aws-account-id=${accountId}/aws-service=vpcflowlogs/aws-region=${region}/year=${y}/month=${m}/day=${d}/`
    : `${root}AWSLogs/${accountId}/vpcflowlogs/${region}/${y}/${m}/${d}/`;
}

async function body(b: unknown): Promise<Buffer> {
  const x = b as { transformToByteArray?: () => Promise<Uint8Array> } | undefined;
  if (x?.transformToByteArray) return Buffer.from(await x.transformToByteArray());
  if (b instanceof Uint8Array) return Buffer.from(b);
  if (typeof b === "string") return Buffer.from(b);
  throw new Error("unreadable S3 object body");
}

export async function readS3Flows(
  cfg: Extract<NetworkFlowConfig, { source: "s3" }>,
  w: Window,
  topo: Topology,
  opts: { accountId: string; credentials?: AwsCredentialProvider; s3?: (r: string, c?: AwsCredentialProvider) => Sender; maxObjects?: number; maxObjectBytes?: number }
): Promise<FlowReadResult> {
  if (!/^\d{12}$/.test(opts.accountId)) throw new Error("The S3 flow log source needs the AWS account id (run Test connection in AWS setup first)");
  const s3 = (opts.s3 ?? defaultFlowS3)(cfg.region, opts.credentials);
  const maxObjects = opts.maxObjects ?? 2000;
  const maxBytes = opts.maxObjectBytes ?? 100 * 1024 * 1024;
  const warnings: string[] = [];
  const dest = `arn:aws:s3:::${cfg.bucket}${cfg.prefix ? `/${cfg.prefix}` : ""}`;
  const known = topo.flowLogs.filter((f) => f.destinationType === "s3" && (f.destination ?? "").replace(/\/+$/, "") === dest).map((f) => f.logFormat ?? DEFAULT_LOG_FORMAT);
  const fallbackFields = parseLogFormat(known[0] ?? DEFAULT_LOG_FORMAT);
  const agg = new FlowAggregator();
  const win = { startSec: sec(w.start), endSec: sec(w.end) };
  const fieldsSeen = new Set<string>();
  let objects = 0;
  let bytesRead = 0;
  let truncated = false;
  const days: string[] = [];
  for (let t = Date.parse(`${w.start}T00:00:00Z`); t < Date.parse(`${w.end}T00:00:00Z`); t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  outer: for (const region of topo.regions) {
    for (const day of days) {
      let token: string | undefined;
      do {
        const page = await s3.send(new ListObjectsV2Command({ Bucket: cfg.bucket, Prefix: s3DayPrefix(cfg, opts.accountId, region, day), ContinuationToken: token, MaxKeys: 1000 }));
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
        for (const o of (page.Contents ?? []) as { Key?: string; Size?: number }[]) {
          if (!o.Key) continue;
          if (o.Key.endsWith(".parquet")) {
            warnings.push("Parquet flow log objects are skipped by the S3 source; use the Athena source for Parquet delivery.");
            continue;
          }
          if (!/\.log(\.gz)?$/.test(o.Key)) continue;
          if (objects >= maxObjects) {
            truncated = true;
            break outer;
          }
          if ((o.Size ?? 0) > maxBytes) {
            warnings.push(`Skipped ${o.Key.split("/").pop()} (larger than the per-object cap).`);
            truncated = true;
            continue;
          }
          const got = await s3.send(new GetObjectCommand({ Bucket: cfg.bucket, Key: o.Key }));
          let buf = await body(got.Body);
          objects += 1;
          bytesRead += buf.length;
          if (o.Key.endsWith(".gz")) buf = gunzipSync(buf, { maxOutputLength: maxBytes });
          const lines = buf.toString("utf8").split("\n");
          let fields = fallbackFields;
          const head = lines[0]?.trim() ?? "";
          if (/^[a-z-]+( [a-z-]+)+$/.test(head) && head.includes("interface-id")) {
            try {
              fields = parseLogFormat(head.split(" ").map((x) => `\${${x}}`).join(" "));
            } catch (err) {
              warnings.push(`${o.Key.split("/").pop()}: ${err instanceof Error ? err.message : String(err)}`);
              continue;
            }
          }
          fields.forEach((x) => fieldsSeen.add(x));
          for (const line of lines) if (line.trim()) agg.add(parseFlowLine(line, fields, win));
        }
      } while (token);
    }
  }
  if (truncated) warnings.push(`The S3 source stopped at ${maxObjects.toLocaleString("en-GB")} objects or skipped oversized ones; the rest stays unattributed (use the Athena source at this volume).`);
  if (agg.droppedBytes) warnings.push("Too many distinct flows for the in-memory aggregator; the remainder stays unattributed (use the Athena source).");
  if (agg.skipped.malformed) warnings.push(`${agg.skipped.malformed} flow record(s) did not match the log format and were skipped.`);
  return {
    rows: [...agg.rows.values()],
    truncated: truncated || agg.droppedBytes > 0,
    objectsRead: objects,
    bytesScanned: bytesRead,
    fields: [...fieldsSeen].filter((f) => ["interface_id", "srcaddr", "dstaddr", ...OPTIONAL_COLS].includes(f as never)),
    warnings: [...new Set(warnings)],
  };
}
