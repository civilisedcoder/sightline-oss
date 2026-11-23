/** Flow-log source config validation (client-safe, no AWS imports). */
import type { NetworkFlowConfig } from "./types";

export const ATHENA_IDENT_RE = /^[a-z_][a-z0-9_]{0,127}$/;
const WORKGROUP_RE = /^[A-Za-z0-9._-]{1,128}$/;
const REGION_RE = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;
/** CloudWatch Logs group names: 1–512 of [\.\-_/#A-Za-z0-9]. */
export const LOG_GROUP_RE = /^[.\-_/#A-Za-z0-9]{1,512}$/;
const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const PREFIX_RE = /^[A-Za-z0-9!_.*'()/-]{0,256}$/;
const PARTITIONS = ["none", "dt-dash", "dt-slash", "day-slash", "ymd"] as const;
/** Logs Insights accepts up to 50 log groups per query. */
export const MAX_LOG_GROUPS = 50;

export type ValidateResult = { ok: true; config: NetworkFlowConfig } | { ok: false; error: string };

export function validateNetworkFlowConfig(raw: unknown): ValidateResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Flow log config must be an object" };
  const r = raw as Record<string, unknown>;
  const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string).trim() : "");
  const region = s("region");
  if (!REGION_RE.test(region)) return { ok: false, error: "Region is invalid" };
  switch (r.source) {
    case "athena": {
      const partition = (s("partition") || "none") as (typeof PARTITIONS)[number];
      if (!ATHENA_IDENT_RE.test(s("database"))) return { ok: false, error: "Glue database must be lower-case letters, digits or _" };
      if (!ATHENA_IDENT_RE.test(s("table"))) return { ok: false, error: "Glue table must be lower-case letters, digits or _" };
      if (!WORKGROUP_RE.test(s("workgroup"))) return { ok: false, error: "Athena workgroup name is invalid" };
      if (!PARTITIONS.includes(partition)) return { ok: false, error: `partition must be one of ${PARTITIONS.join(", ")}` };
      return { ok: true, config: { source: "athena", database: s("database"), table: s("table"), workgroup: s("workgroup"), region, partition } };
    }
    case "logs-insights": {
      const groups = Array.isArray(r.logGroups) ? r.logGroups : typeof r.logGroups === "string" ? r.logGroups.split(",") : [];
      const logGroups = [...new Set(groups.map((g) => (typeof g === "string" ? g.trim() : "")).filter(Boolean))];
      if (!logGroups.length) return { ok: false, error: "Add at least one flow log group" };
      if (logGroups.length > MAX_LOG_GROUPS) return { ok: false, error: `At most ${MAX_LOG_GROUPS} log groups (one Logs Insights query)` };
      if (logGroups.some((g) => !LOG_GROUP_RE.test(g))) return { ok: false, error: "A log group name is invalid" };
      return { ok: true, config: { source: "logs-insights", region, logGroups } };
    }
    case "s3": {
      const bucket = s("bucket");
      const prefix = s("prefix").replace(/^\/+|\/+$/g, "");
      if (!BUCKET_RE.test(bucket)) return { ok: false, error: "S3 bucket name is invalid" };
      if (!PREFIX_RE.test(prefix) || prefix.includes("..")) return { ok: false, error: "S3 prefix is invalid" };
      return { ok: true, config: { source: "s3", region, bucket, prefix, hive: r.hive === true || r.hive === "true" } };
    }
    default:
      return { ok: false, error: "source must be athena, logs-insights or s3" };
  }
}

/**
 * In-account deployments: SIGHTLINE_FLOW_LOGS_SOURCE=athena|logs-insights|s3 plus
 * SIGHTLINE_FLOW_LOGS_REGION and the source's fields (DATABASE/TABLE/WORKGROUP/PARTITION,
 * LOG_GROUPS (comma separated), BUCKET/PREFIX/HIVE).
 */
export function networkFlowConfigFromEnv(env: NodeJS.ProcessEnv = process.env): NetworkFlowConfig | undefined {
  const source = env.SIGHTLINE_FLOW_LOGS_SOURCE?.trim();
  if (!source) return undefined;
  const v = validateNetworkFlowConfig({
    source,
    region: env.SIGHTLINE_FLOW_LOGS_REGION ?? env.AWS_REGION ?? "us-east-1",
    database: env.SIGHTLINE_FLOW_LOGS_DATABASE,
    table: env.SIGHTLINE_FLOW_LOGS_TABLE,
    workgroup: env.SIGHTLINE_FLOW_LOGS_WORKGROUP,
    partition: env.SIGHTLINE_FLOW_LOGS_PARTITION,
    logGroups: env.SIGHTLINE_FLOW_LOGS_LOG_GROUPS,
    bucket: env.SIGHTLINE_FLOW_LOGS_BUCKET,
    prefix: env.SIGHTLINE_FLOW_LOGS_PREFIX,
    hive: env.SIGHTLINE_FLOW_LOGS_HIVE,
  });
  return v.ok ? v.config : undefined;
}
