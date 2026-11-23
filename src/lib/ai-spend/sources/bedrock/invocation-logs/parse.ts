/**
 * Bedrock model invocation logs: parsing and normalisation (pure).
 *
 * Only metadata is kept: day, account, region, operation, model id, calling
 * principal, requestMetadata and token counts. Prompt and completion bodies
 * (input.inputBodyJson / output.outputBodyJson) are dropped as soon as a line
 * is parsed and are never stored, logged or returned.
 *
 * Record format: https://docs.aws.amazon.com/bedrock/latest/userguide/model-invocation-logging.html
 */

export type TokenKind = "input" | "output" | "cache_read" | "cache_write";
export const TOKEN_KINDS: TokenKind[] = ["input", "output", "cache_read", "cache_write"];

/** One aggregated usage slice: identical day/account/region/model/principal/metadata. */
export interface UsageSlice {
  day: string;
  accountId: string;
  region: string;
  /** Model id as logged (id, inference profile id or ARN). */
  modelId: string;
  /** Last path segment of the id, e.g. "global.anthropic.claude-sonnet-4-…". */
  bareModelId: string;
  /** "global" for global cross-region inference profiles, else "regional". */
  scope: "global" | "regional";
  /** Normalised IAM principal (see normalisePrincipal), when logged. */
  principal?: string;
  metadata: Record<string, string>;
  invocations: number;
  tokens: Record<TokenKind, number>;
}

export type SkipReason = "malformed" | "not-invocation-log" | "missing-fields" | "no-tokens" | "outside-window";

export interface ParseStats {
  lines: number;
  kept: number;
  skipped: Record<SkipReason, number>;
}

export function emptyParseStats(): ParseStats {
  return { lines: 0, kept: 0, skipped: { malformed: 0, "not-invocation-log": 0, "missing-fields": 0, "no-tokens": 0, "outside-window": 0 } };
}

/** Bare id: the last "/" segment of an ARN or id ("…:inference-profile/global.x" → "global.x"). */
export function bareModelId(id: string): string {
  const s = String(id ?? "").trim();
  return s.slice(s.lastIndexOf("/") + 1);
}

/** Cross-region inference profile prefixes ("us.", "eu.", "global." …). */
const GEO_PREFIX = /^(us|eu|apac|global|jp|au|ca|us-gov)\./;

export function inferenceScope(id: string): "global" | "regional" {
  return /^global\./.test(bareModelId(id)) ? "global" : "regional";
}

/** Id without the cross-region prefix, e.g. "anthropic.claude-3-5-sonnet-20240620-v1:0". */
export function foundationModelId(id: string): string {
  return bareModelId(id).replace(GEO_PREFIX, "");
}

/**
 * IAM principal as a readable value (same shapes as Vantage's principal_id):
 * Identity Center session → session name; other assumed role → role/session;
 * IAM user or role → name; anything else → unchanged. The account id is never kept
 * for recognised shapes.
 */
export function normalisePrincipal(arn: string | undefined): string | undefined {
  if (!arn || typeof arn !== "string") return undefined;
  const m = /^arn:aws[\w-]*:(?:sts|iam)::\d{12}:(assumed-role|user|role)\/(.+)$/.exec(arn.trim());
  if (!m) return arn.trim().slice(0, 256) || undefined;
  const [, kind, rest] = m;
  if (kind === "assumed-role") {
    const parts = rest.split("/");
    const session = parts[parts.length - 1] ?? "";
    const role = parts.slice(0, -1).join("/");
    if (/^AWSReservedSSO_/.test(role.split("/").pop() ?? "")) return session;
    return `${role.split("/").pop()}/${session}`;
  }
  return rest.split("/").pop();
}

/** AWS allows 16 pairs of up to 256 chars; values here are labels, so strip control characters. */
function cleanMetadata(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  let n = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (n >= 16) break;
    if (typeof v !== "string" && typeof v !== "number") continue;
    const key = k.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 256);
    const val = String(v).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 256);
    if (!key || !val) continue;
    out[key] = val;
    n += 1;
  }
  return out;
}

function count(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export type ParsedInvocation = Omit<UsageSlice, "invocations">;

/**
 * Parse one JSON log line. Returns the metadata-only invocation, or a skip reason.
 * `window` is [startDay, endDay) in YYYY-MM-DD (UTC).
 */
export function parseInvocationLine(line: string, window?: { start: string; end: string }): ParsedInvocation | SkipReason {
  let rec: Record<string, unknown>;
  try {
    rec = JSON.parse(line);
  } catch {
    return "malformed";
  }
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) return "malformed";
  if (rec.schemaType !== undefined && rec.schemaType !== "ModelInvocationLog") return "not-invocation-log";
  const ts = typeof rec.timestamp === "string" ? rec.timestamp : "";
  const modelId = typeof rec.modelId === "string" ? rec.modelId.trim() : "";
  const accountId = typeof rec.accountId === "string" ? rec.accountId : "";
  const region = typeof rec.region === "string" ? rec.region : "";
  const t = Date.parse(ts);
  if (!modelId || !Number.isFinite(t) || !/^\d{12}$/.test(accountId) || !/^[a-z]{2}(-gov)?-[a-z]+-\d$/.test(region)) return "missing-fields";
  const day = new Date(t).toISOString().slice(0, 10);
  if (window && (day < window.start || day >= window.end)) return "outside-window";
  const input = (rec.input ?? {}) as Record<string, unknown>;
  const output = (rec.output ?? {}) as Record<string, unknown>;
  const tokens: Record<TokenKind, number> = {
    input: count(input.inputTokenCount),
    output: count(output.outputTokenCount),
    cache_read: count(input.cacheReadInputTokenCount),
    cache_write: count(input.cacheWriteInputTokenCount),
  };
  if (!TOKEN_KINDS.some((k) => tokens[k] > 0)) return "no-tokens";
  const identity = (rec.identity ?? {}) as Record<string, unknown>;
  const principal = normalisePrincipal(typeof identity.arn === "string" ? identity.arn : undefined);
  return {
    day,
    accountId,
    region,
    modelId,
    bareModelId: bareModelId(modelId),
    scope: inferenceScope(modelId),
    ...(principal ? { principal } : {}),
    metadata: cleanMetadata(rec.requestMetadata),
    tokens,
  };
}

/** Aggregates parsed lines into slices (bounded: beyond maxSlices, metadata is dropped from new slices). */
export class SliceAggregator {
  readonly slices = new Map<string, UsageSlice>();
  readonly stats = emptyParseStats();
  collapsed = 0;
  constructor(
    private readonly window?: { start: string; end: string },
    private readonly maxSlices = 100_000
  ) {}

  addText(text: string): void {
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line) continue;
      this.stats.lines += 1;
      const p = parseInvocationLine(line, this.window);
      if (typeof p === "string") {
        this.stats.skipped[p] += 1;
        continue;
      }
      this.stats.kept += 1;
      this.add(p);
    }
  }

  add(p: ParsedInvocation): void {
    const base = [p.day, p.accountId, p.region, p.modelId, p.principal ?? ""];
    let metadata = p.metadata;
    let key = JSON.stringify([...base, Object.entries(metadata).sort(([a], [b]) => a.localeCompare(b))]);
    if (!this.slices.has(key) && this.slices.size >= this.maxSlices) {
      metadata = {};
      this.collapsed += 1;
      key = JSON.stringify([...base, []]);
    }
    const s =
      this.slices.get(key) ??
      ({ ...p, metadata, invocations: 0, tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 } } as UsageSlice);
    s.invocations += 1;
    for (const k of TOKEN_KINDS) s.tokens[k] += p.tokens[k];
    this.slices.set(key, s);
  }
}

// ── Cost Explorer side ───────────────────────────────────────────────────────

/** Usage-type region prefixes (AWS billing codes). Unknown prefixes become a wildcard. */
export const REGION_CODES: Record<string, string> = {
  USE1: "us-east-1", USE2: "us-east-2", USW1: "us-west-1", USW2: "us-west-2",
  UGW1: "us-gov-west-1", UGE1: "us-gov-east-1", CAN1: "ca-central-1",
  EUW1: "eu-west-1", EUW2: "eu-west-2", EUW3: "eu-west-3", EUC1: "eu-central-1", EUC2: "eu-central-2",
  EUN1: "eu-north-1", EUS1: "eu-south-1", EUS2: "eu-south-2",
  APN1: "ap-northeast-1", APN2: "ap-northeast-2", APN3: "ap-northeast-3",
  APS1: "ap-southeast-1", APS2: "ap-southeast-2", APS3: "ap-south-1", APS4: "ap-southeast-3", APS5: "ap-south-2",
  SAE1: "sa-east-1", MES1: "me-south-1", MEC1: "me-central-1", AFS1: "af-south-1", APE1: "ap-east-1", ILC1: "il-central-1",
};

export function regionFromUsageType(usageType: string): string | undefined {
  const m = /^([A-Z]{3}\d)-/.exec(usageType);
  return m ? REGION_CODES[m[1]] : undefined;
}

export type PassThroughReason = "not-token-usage" | "batch" | "non-standard-tier" | "unknown-model";

export interface CostRowShape {
  kind?: TokenKind;
  /** "global" when the usage type says so; otherwise unknown (wildcard). */
  scope?: "global";
  region?: string;
  pass?: PassThroughReason;
}

/** Token kind, tier and scope from a Bedrock usage type. Never guesses: unknown → pass through. */
export function shapeFromUsageType(usageType: string): CostRowShape {
  const u = usageType.toLowerCase();
  const region = regionFromUsageType(usageType);
  const base = region ? { region } : {};
  if (/batch/.test(u)) return { ...base, pass: "batch" };
  if (/priority|flex|reserved|provisioned|model.?unit|custom.?model/.test(u)) return { ...base, pass: "non-standard-tier" };
  let kind: TokenKind | undefined;
  if (/cache.?read/.test(u)) kind = "cache_read";
  else if (/cache.?write/.test(u)) kind = "cache_write";
  else if (/input.?token|inputtokencount/.test(u)) kind = "input";
  else if (/output.?token|outputtokencount/.test(u)) kind = "output";
  if (!kind) return { ...base, pass: "not-token-usage" };
  return { ...base, kind, ...(/global/.test(u) ? { scope: "global" as const } : {}) };
}

/** "Claude Sonnet 4 (Amazon Bedrock Edition)" → "Claude Sonnet 4"; first-party service → undefined. */
export function marketplaceModelName(service: string): string | undefined {
  const m = /^(.*?)\s*\(Amazon Bedrock Edition\)\s*$/i.exec(service);
  return m && m[1] ? m[1] : undefined;
}
