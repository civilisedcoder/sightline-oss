/**
 * Resolves the IAM principal Sightline uses to assume customer read-only roles
 * (the "trusted principal" in the customer's trust policy).
 *
 * Order: SIGHTLINE_SCANNER_PRINCIPAL_ARN / SIGHTLINE_SCANNER_ROLE_ARN, then
 * sts:GetCallerIdentity with the app's own credential chain (no IAM permission
 * needed). An STS assumed-role ARN is mapped to its IAM role ARN, because a
 * trust policy names the role, not the session. IAM user ARNs are used as is.
 *
 * Never logs the resolved ARN (it contains an account ID).
 */
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { awsConfig } from "@/lib/aws/endpoint";

export type ScannerPrincipalKind = "role" | "user" | "root" | "other";
export type ScannerPrincipalSource = "env" | "sts" | "none";

export interface ScannerPrincipal {
  /** IAM principal ARN for a trust policy, or null when it could not be resolved. */
  arn: string | null;
  source: ScannerPrincipalSource;
  kind: ScannerPrincipalKind | null;
}

export const SCANNER_PRINCIPAL_PLACEHOLDER = "arn:aws:iam::YOUR_SIGHTLINE_ACCOUNT:role/SightlineScanner";

const IAM_PRINCIPAL_RE = /^arn:(aws[a-z-]*):iam::(\d{12}):(role|user)\/([\w+=,.@\/-]+)$/;
const ROOT_RE = /^arn:(aws[a-z-]*):iam::(\d{12}):root$/;
const ASSUMED_ROLE_RE = /^arn:(aws[a-z-]*):sts::(\d{12}):assumed-role\/([\w+=,.@-]+)\/[^/]+$/;

/** Map an STS/IAM caller ARN to the IAM principal a trust policy should name. */
export function normalizeCallerArn(arn: string | undefined | null): { arn: string; kind: ScannerPrincipalKind } | null {
  const v = (arn ?? "").trim();
  if (!v || v.includes("YOUR_")) return null;
  const assumed = ASSUMED_ROLE_RE.exec(v);
  if (assumed) return { arn: `arn:${assumed[1]}:iam::${assumed[2]}:role/${assumed[3]}`, kind: "role" };
  const iam = IAM_PRINCIPAL_RE.exec(v);
  if (iam) return { arn: v, kind: iam[3] as "role" | "user" };
  if (ROOT_RE.test(v)) return { arn: v, kind: "root" };
  return null;
}

export function configuredScannerPrincipal(env: Record<string, string | undefined> = process.env): string | null {
  const v = env.SIGHTLINE_SCANNER_PRINCIPAL_ARN?.trim() || env.SIGHTLINE_SCANNER_ROLE_ARN?.trim();
  return v && !v.includes("YOUR_") ? v : null;
}

export type CallerIdentityLookup = () => Promise<string | undefined>;

async function stsCallerArn(): Promise<string | undefined> {
  const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || "us-east-1";
  const sts = new STSClient(awsConfig({ region, maxAttempts: 2 }));
  try {
    const id = await sts.send(new GetCallerIdentityCommand({}), { abortSignal: AbortSignal.timeout(5000) });
    return id.Arn;
  } finally {
    sts.destroy();
  }
}

const SUCCESS_TTL_MS = 10 * 60 * 1000;
const FAILURE_TTL_MS = 60 * 1000;
let cached: { value: ScannerPrincipal; at: number; key: string } | null = null;
let inflight: Promise<ScannerPrincipal> | null = null;

export function clearScannerPrincipalCache(): void {
  cached = null;
  inflight = null;
}

/**
 * Resolve the scanner principal (cached: 10 min on success, 1 min on failure).
 * `lookup` is injectable for tests.
 */
export async function resolveScannerPrincipal(
  opts: { lookup?: CallerIdentityLookup; env?: Record<string, string | undefined>; now?: () => number } = {}
): Promise<ScannerPrincipal> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now;
  const configured = configuredScannerPrincipal(env);
  if (configured) {
    const n = normalizeCallerArn(configured);
    return { arn: configured, source: "env", kind: n?.kind ?? "other" };
  }
  const key = [env.AWS_PROFILE ?? "", env.AWS_ACCESS_KEY_ID ? "static" : "", env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI ?? "", env.AWS_WEB_IDENTITY_TOKEN_FILE ?? ""].join("|");
  if (cached && cached.key === key) {
    const ttl = cached.value.arn ? SUCCESS_TTL_MS : FAILURE_TTL_MS;
    if (now() - cached.at < ttl) return cached.value;
  }
  if (inflight) return inflight;
  inflight = (async () => {
    let value: ScannerPrincipal;
    try {
      const caller = await (opts.lookup ?? stsCallerArn)();
      const n = normalizeCallerArn(caller);
      value = n ? { arn: n.arn, source: "sts", kind: n.kind } : { arn: null, source: "none", kind: null };
    } catch {
      value = { arn: null, source: "none", kind: null };
    }
    cached = { value, at: now(), key };
    return value;
  })();
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}

/** True when the process clearly runs on ECS/Fargate/EKS pod identity-style container credentials or Lambda. */
export function hasContainerCredentials(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(
    env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI || env.AWS_CONTAINER_CREDENTIALS_FULL_URI || env.ECS_CONTAINER_METADATA_URI_V4 || env.ECS_CONTAINER_METADATA_URI || env.AWS_LAMBDA_FUNCTION_NAME
  );
}

/**
 * Suggested "Where does Sightline run?" when the admin has not chosen yet:
 * SaaS (cross-account role) when Sightline's own identity is an IAM user, or
 * when it is not running on ECS/EC2 compute. Null = leave unselected.
 */
export function suggestedDeploymentMode(p: ScannerPrincipal, env: Record<string, string | undefined> = process.env, onEc2 = false): "saas" | null {
  if (p.kind === "user") return "saas";
  if (!hasContainerCredentials(env) && !onEc2) return "saas";
  return null;
}

/** Region for onboarding CLI commands: the app's AWS_REGION, else us-east-1. */
export function appAwsRegion(env: Record<string, string | undefined> = process.env): string {
  return env.AWS_REGION?.trim() || env.AWS_DEFAULT_REGION?.trim() || "us-east-1";
}

/**
 * Probe the EC2 instance metadata service (IMDSv2 token) with a short timeout.
 * A 2xx means the process runs on EC2. Cached for the process lifetime.
 */
let ec2Probe: Promise<boolean> | null = null;
export function detectEc2(fetchImpl: typeof fetch = fetch, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  if (env.AWS_EC2_METADATA_DISABLED === "true" || hasContainerCredentials(env)) return Promise.resolve(false);
  if (!ec2Probe) {
    ec2Probe = fetchImpl("http://169.254.169.254/latest/api/token", {
      method: "PUT",
      headers: { "x-aws-ec2-metadata-token-ttl-seconds": "60" },
      signal: AbortSignal.timeout(400),
    })
      .then((r) => r.ok)
      .catch(() => false);
  }
  return ec2Probe;
}
export function clearEc2ProbeCache(): void {
  ec2Probe = null;
}
