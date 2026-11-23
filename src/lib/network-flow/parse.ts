/**
 * VPC Flow Log record parsing and aggregation (pure). Works on the text format
 * delivered to CloudWatch Logs and S3 (space-separated fields in the order of
 * the flow log's LogFormat; "-" means no value). Only metadata is kept; flow
 * logs carry no payloads.
 */
import type { FlowAggregate } from "./types";

/** AWS default flow log format (version 2). */
export const DEFAULT_LOG_FORMAT =
  "${version} ${account-id} ${interface-id} ${srcaddr} ${dstaddr} ${srcport} ${dstport} ${protocol} ${packets} ${bytes} ${start} ${end} ${action} ${log-status}";

/** Fields Sightline needs; everything else in a custom format is ignored. */
export const REQUIRED_FIELDS = ["interface_id", "srcaddr", "dstaddr", "bytes"] as const;
export const OPTIONAL_FIELDS = ["flow_direction", "pkt_src_aws_service", "pkt_dst_aws_service", "traffic_path", "action", "log_status", "start"] as const;

/** "${interface-id} ${srcaddr}" → ["interface_id", "srcaddr"]. Throws on anything else. */
export function parseLogFormat(format: string): string[] {
  const tokens = format.trim().split(/\s+/);
  const out: string[] = [];
  for (const t of tokens) {
    const m = /^\$\{([a-z0-9-]+)\}$/.exec(t);
    if (!m) throw new Error(`Unsupported flow log format token "${t.slice(0, 40)}"`);
    out.push(m[1].replace(/-/g, "_"));
  }
  const missing = REQUIRED_FIELDS.filter((f) => !out.includes(f));
  if (missing.length) throw new Error(`Flow log format lacks ${missing.join(", ")}; Sightline needs interface-id, srcaddr, dstaddr and bytes`);
  return out;
}

export interface ParsedRecord {
  interfaceId: string;
  srcaddr: string;
  dstaddr: string;
  bytes: number;
  flowDirection?: "ingress" | "egress";
  pktSrcService?: string;
  pktDstService?: string;
  trafficPath?: number;
  start?: number;
}

export type SkipReason = "header" | "malformed" | "rejected" | "no-data" | "out-of-window";

const val = (v: string | undefined) => (v === undefined || v === "-" || v === "" ? undefined : v);

/**
 * Parse one record. Returns a skip reason for headers, malformed lines,
 * REJECTed flows (not delivered, so not billed as transfer) and NODATA/SKIPDATA.
 */
export function parseFlowLine(line: string, fields: string[], window?: { startSec: number; endSec: number }): ParsedRecord | SkipReason {
  const parts = line.trim().split(/\s+/);
  if (parts.length !== fields.length) return "malformed";
  const get = (f: string) => {
    const i = fields.indexOf(f);
    return i < 0 ? undefined : val(parts[i]);
  };
  const bytesRaw = get("bytes");
  if (bytesRaw === "bytes" || get("interface_id") === "interface-id") return "header";
  const status = get("log_status");
  if (status && status !== "OK") return "no-data";
  if (get("action") === "REJECT") return "rejected";
  const interfaceId = get("interface_id");
  const srcaddr = get("srcaddr");
  const dstaddr = get("dstaddr");
  const bytes = Number(bytesRaw);
  if (!interfaceId || !srcaddr || !dstaddr || !Number.isFinite(bytes) || bytes < 0) return "malformed";
  const start = Number(get("start"));
  if (window && Number.isFinite(start) && (start < window.startSec || start >= window.endSec)) return "out-of-window";
  const dir = get("flow_direction");
  const tp = Number(get("traffic_path"));
  return {
    interfaceId,
    srcaddr,
    dstaddr,
    bytes,
    ...(dir === "ingress" || dir === "egress" ? { flowDirection: dir } : {}),
    ...(get("pkt_src_aws_service") ? { pktSrcService: get("pkt_src_aws_service") } : {}),
    ...(get("pkt_dst_aws_service") ? { pktDstService: get("pkt_dst_aws_service") } : {}),
    ...(Number.isInteger(tp) && tp > 0 ? { trafficPath: tp } : {}),
    ...(Number.isFinite(start) ? { start } : {}),
  };
}

/** Sums bytes per (ENI, src, dst, direction, services, path) with a key cap. */
export class FlowAggregator {
  readonly rows = new Map<string, FlowAggregate>();
  readonly skipped: Record<SkipReason, number> = { header: 0, malformed: 0, rejected: 0, "no-data": 0, "out-of-window": 0 };
  records = 0;
  /** Bytes of records that arrived after the key cap was hit (left unattributed). */
  droppedBytes = 0;
  constructor(readonly maxKeys = 200_000) {}

  add(r: ParsedRecord | SkipReason) {
    if (typeof r === "string") {
      this.skipped[r] += 1;
      return;
    }
    this.records += 1;
    const key = [r.interfaceId, r.srcaddr, r.dstaddr, r.flowDirection ?? "", r.pktSrcService ?? "", r.pktDstService ?? "", r.trafficPath ?? ""].join("|");
    const cur = this.rows.get(key);
    if (cur) {
      cur.bytes += r.bytes;
      return;
    }
    if (this.rows.size >= this.maxKeys) {
      this.droppedBytes += r.bytes;
      return;
    }
    const { start: _start, ...rest } = r; // eslint-disable-line @typescript-eslint/no-unused-vars
    this.rows.set(key, { ...rest });
  }
}

/* ── IPv4 helpers ───────────────────────────────────────────────────────── */

export function ipv4ToInt(ip: string): number | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return undefined;
  const o = m.slice(1).map(Number);
  if (o.some((x) => x > 255)) return undefined;
  return ((o[0] << 24) >>> 0) + (o[1] << 16) + (o[2] << 8) + o[3];
}

export interface Cidr {
  base: number;
  mask: number;
  bits: number;
}

export function parseCidr(cidr: string): Cidr | undefined {
  const [ip, b] = cidr.split("/");
  const base = ipv4ToInt(ip ?? "");
  const bits = Number(b);
  if (base === undefined || !Number.isInteger(bits) || bits < 0 || bits > 32) return undefined;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { base: (base & mask) >>> 0, mask, bits };
}

export function cidrContains(c: Cidr, ip: number): boolean {
  return ((ip & c.mask) >>> 0) === c.base;
}

const PRIVATE = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10"].map((c) => parseCidr(c)!);

/** RFC 1918 or shared address space (CGNAT). IPv6 ULA/link-local count as private too. */
export function isPrivateAddress(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n !== undefined) return PRIVATE.some((c) => cidrContains(c, n));
  const l = ip.toLowerCase();
  return l.startsWith("fd") || l.startsWith("fc") || l.startsWith("fe80");
}
