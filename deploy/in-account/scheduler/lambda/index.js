// Sightline scheduler trigger. EventBridge Scheduler invokes this with
// {"job":"scan"|"alerts"|"digest"|"iac"|"all"}; it signs a single-use token with the
// cron secret from SSM Parameter Store (SecureString) and POSTs to
// <SIGHTLINE_URL>/api/cron/run. It holds no AWS permissions beyond reading
// that one parameter, and never logs the secret or the token.
const crypto = require("crypto");
const { SSMClient, GetParameterCommand } = require("@aws-sdk/client-ssm");

const JOBS = new Set(["scan", "alerts", "digest", "iac", "all"]);
let cached;

async function cronSecret() {
  if (cached) return cached;
  const out = await new SSMClient({}).send(new GetParameterCommand({ Name: process.env.CRON_SECRET_PARAMETER, WithDecryption: true }));
  cached = out.Parameter && out.Parameter.Value;
  if (!cached || cached.length < 32) throw new Error("Cron secret parameter is missing or shorter than 32 characters");
  return cached;
}

exports.handler = async (event) => {
  const job = event && event.job;
  if (!JOBS.has(job)) throw new Error("Unknown job");
  const ts = Math.floor(Date.now() / 1000);
  const nonce = crypto.randomBytes(16).toString("hex");
  const mac = crypto.createHmac("sha256", await cronSecret()).update(`v1.${ts}.${nonce}.${job}`).digest("hex");
  const base = String(process.env.SIGHTLINE_URL || "").replace(/\/+$/, "");
  const res = await fetch(`${base}/api/cron/run?job=${job}`, { method: "POST", headers: { "x-sightline-cron": `v1.${ts}.${nonce}.${mac}` }, signal: AbortSignal.timeout(280000) });
  const text = await res.text();
  console.log(JSON.stringify({ job, status: res.status }));
  if (res.status >= 400) throw new Error(`Sightline returned HTTP ${res.status}`);
  return { status: res.status, body: text.slice(0, 2000) };
};
