import { ATHENA_IDENT_RE } from "./cur-sql";

/** Where the customer's CUR 2.0 export is queryable (all in their account). */
export interface CurConfig {
  database: string;
  table: string;
  workgroup: string;
  region: string;
}

const WORKGROUP_RE = /^[A-Za-z0-9._-]{1,128}$/;
const REGION_RE = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;

export function validateCurConfig(raw: unknown): { ok: true; config: CurConfig } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "CUR config must be an object" };
  const r = raw as Record<string, unknown>;
  const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string).trim() : "");
  const config: CurConfig = { database: s("database"), table: s("table"), workgroup: s("workgroup"), region: s("region") };
  if (!ATHENA_IDENT_RE.test(config.database)) return { ok: false, error: "Glue database must be lower-case letters, digits or _" };
  if (!ATHENA_IDENT_RE.test(config.table)) return { ok: false, error: "Glue table must be lower-case letters, digits or _" };
  if (!WORKGROUP_RE.test(config.workgroup)) return { ok: false, error: "Athena workgroup name is invalid" };
  if (!REGION_RE.test(config.region)) return { ok: false, error: "Region is invalid" };
  return { ok: true, config };
}

/** In-account deployments can set CUR via env (from the CFN/TF outputs). */
export function curConfigFromEnv(env: NodeJS.ProcessEnv = process.env): CurConfig | undefined {
  if (!env.SIGHTLINE_CUR_DATABASE && !env.SIGHTLINE_CUR_WORKGROUP) return undefined;
  const v = validateCurConfig({
    database: env.SIGHTLINE_CUR_DATABASE,
    table: env.SIGHTLINE_CUR_TABLE ?? "cur_data",
    workgroup: env.SIGHTLINE_CUR_WORKGROUP,
    region: env.SIGHTLINE_CUR_REGION ?? env.AWS_REGION ?? "us-east-1",
  });
  return v.ok ? v.config : undefined;
}
