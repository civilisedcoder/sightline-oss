/**
 * Entry point for the Sightline Terraform plan cost GitHub Action and
 * Bitbucket Pipelines step. Bundled to actions/terraform-plan-cost/dist/index.mjs
 * by scripts/build-plan-cost-action.mjs (no npm install needed in CI).
 *
 * Reads `terraform show -json <planfile>` output, prices it with Sightline's
 * verified AWS list-price tables, writes the report to the job summary and
 * creates or updates one PR comment. Read-only: it never runs terraform,
 * never calls AWS, never applies or merges; its only write is that comment.
 *
 * Exit codes: 0 ok, 1 cost increase above fail-on-increase, 2 bad input/config.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { estimatePlanCost, PlanCostError } from "./estimate";
import { upsertComment, type CommentTarget, type FetchLike } from "./post";
import { renderComment, summaryLine } from "./render";
import type { PlanCostReport, TerraformPlanJson } from "./types";

export interface CliEnv {
  [k: string]: string | undefined;
}

export interface CliResult {
  exitCode: number;
  report?: PlanCostReport;
  comment?: string;
  posted?: "created" | "updated" | "skipped" | "failed";
  logs: string[];
}

/** GitHub sets INPUT_<NAME> (upper-cased, hyphens kept); flags win, then inputs, then SIGHTLINE_* env. */
function opt(args: string[], env: CliEnv, name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  if (i >= 0 && args[i + 1] !== undefined) return args[i + 1];
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const v = env[`INPUT_${name.toUpperCase()}`] ?? env[`SIGHTLINE_${name.toUpperCase().replace(/-/g, "_")}`];
  return v === undefined || v.trim() === "" ? undefined : v.trim();
}

function num(v: string | undefined, name: string): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new PlanCostError(`${name} must be a number, got "${v}"`);
  return n;
}

function detectTarget(args: string[], env: CliEnv, readFile: (p: string) => string, logs: string[]): CommentTarget | undefined {
  const mode = (opt(args, env, "comment") ?? "auto").toLowerCase();
  if (mode === "false" || mode === "none" || mode === "off") return undefined;
  const wantGh = mode === "github" || (mode === "auto" || mode === "true") && env.GITHUB_ACTIONS === "true";
  const wantBb = mode === "bitbucket" || (mode === "auto" || mode === "true") && !!env.BITBUCKET_BUILD_NUMBER;
  if (wantGh) {
    const token = opt(args, env, "github-token") ?? env.GITHUB_TOKEN;
    let pr = num(opt(args, env, "pr-number"), "pr-number");
    if (pr === undefined && env.GITHUB_EVENT_PATH) {
      try {
        const ev = JSON.parse(readFile(env.GITHUB_EVENT_PATH)) as { pull_request?: { number?: number }; number?: number };
        pr = ev.pull_request?.number;
      } catch {
        /* not a PR event */
      }
    }
    if (!pr) return void logs.push("Not a pull request run: skipping the PR comment (report is in the job summary).");
    if (!token || !env.GITHUB_REPOSITORY) return void logs.push("No github-token / GITHUB_REPOSITORY: skipping the PR comment.");
    return { host: "github", apiUrl: env.GITHUB_API_URL ?? "https://api.github.com", repo: env.GITHUB_REPOSITORY, prNumber: pr, token };
  }
  if (wantBb) {
    const token = opt(args, env, "bitbucket-token");
    const pr = num(env.BITBUCKET_PR_ID, "BITBUCKET_PR_ID");
    if (!pr) return void logs.push("Not a pull request pipeline (no BITBUCKET_PR_ID): skipping the PR comment.");
    if (!token || !env.BITBUCKET_WORKSPACE || !env.BITBUCKET_REPO_SLUG) return void logs.push("No SIGHTLINE_BITBUCKET_TOKEN / workspace / repo slug: skipping the PR comment.");
    return { host: "bitbucket", apiUrl: "https://api.bitbucket.org/2.0", workspace: env.BITBUCKET_WORKSPACE, repoSlug: env.BITBUCKET_REPO_SLUG, prId: pr, token };
  }
  return undefined;
}

export interface CliDeps {
  env: CliEnv;
  fetch: FetchLike;
  readFile: (p: string) => string;
  writeFile: (p: string, s: string) => void;
  appendFile: (p: string, s: string) => void;
}

export async function runCli(args: string[], deps: CliDeps): Promise<CliResult> {
  const { env } = deps;
  const logs: string[] = [];
  let report: PlanCostReport;
  let failOnIncrease: number | undefined;
  let comment: string;
  let target: CommentTarget | undefined;
  try {
    const planPath = opt(args, env, "plan-json");
    if (!planPath) throw new PlanCostError("plan-json is required: the path to `terraform show -json <planfile>` output");
    let plan: TerraformPlanJson;
    try {
      plan = JSON.parse(deps.readFile(planPath)) as TerraformPlanJson;
    } catch (e) {
      throw new PlanCostError(`could not read plan JSON at ${planPath}: ${(e as Error).message.split("\n")[0]}`);
    }
    failOnIncrease = num(opt(args, env, "fail-on-increase"), "fail-on-increase");
    report = estimatePlanCost(plan, {
      currency: opt(args, env, "currency") ?? "USD",
      fxRate: num(opt(args, env, "fx-rate"), "fx-rate"),
      defaultRegion: opt(args, env, "aws-region") ?? env.AWS_REGION ?? env.AWS_DEFAULT_REGION,
    });
    const breached = failOnIncrease !== undefined && report.deltaMonthly > failOnIncrease;
    target = detectTarget(args, env, deps.readFile, logs);
    comment = renderComment(report, { failOnIncrease, thresholdBreached: breached, title: opt(args, env, "title"), html: target?.host !== "bitbucket" && !env.BITBUCKET_BUILD_NUMBER });
  } catch (e) {
    if (e instanceof PlanCostError) {
      logs.push(`::error::Sightline plan cost: ${e.message}`);
      return { exitCode: 2, logs };
    }
    throw e;
  }

  logs.push(summaryLine(report));
  const out = opt(args, env, "output");
  if (out) deps.writeFile(out, comment);
  if (env.GITHUB_STEP_SUMMARY) deps.appendFile(env.GITHUB_STEP_SUMMARY, comment + "\n");
  if (env.GITHUB_OUTPUT) {
    const r2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
    deps.appendFile(env.GITHUB_OUTPUT, [`monthly-delta=${r2(report.deltaMonthly)}`, `monthly-before=${r2(report.beforeMonthly)}`, `monthly-after=${r2(report.afterMonthly)}`, `unpriced-count=${report.unpricedChanges}`, `currency=${report.currency}`].join("\n") + "\n");
  }

  let posted: CliResult["posted"] = "skipped";
  if (target) {
    try {
      posted = await upsertComment(target, comment, deps.fetch);
      logs.push(`PR comment ${posted}.`);
    } catch (e) {
      posted = "failed";
      // A fork PR gets a read-only token: report it, but don't fail the build over a comment.
      logs.push(`::warning::Could not post the PR comment: ${(e as Error).message}`);
    }
  }

  const breached = failOnIncrease !== undefined && report.deltaMonthly > failOnIncrease;
  if (breached) logs.push(`::error::Monthly cost increase ${report.deltaMonthly.toFixed(2)} ${report.currency} is above fail-on-increase ${failOnIncrease}`);
  return { exitCode: breached ? 1 : 0, report, comment, posted, logs };
}

/* c8 ignore start: process wiring */
const isMain = typeof process !== "undefined" && process.argv[1] && /(index\.mjs|cli\.ts)$/.test(process.argv[1]);
if (isMain) {
  runCli(process.argv.slice(2), {
    env: process.env,
    fetch: fetch as unknown as FetchLike,
    readFile: (p) => readFileSync(p, "utf8"),
    writeFile: (p, s) => writeFileSync(p, s),
    appendFile: (p, s) => appendFileSync(p, s),
  })
    .then((r) => {
      for (const l of r.logs) console.log(l);
      process.exitCode = r.exitCode;
    })
    .catch((e) => {
      console.log(`::error::Sightline plan cost failed: ${(e as Error).message}`);
      process.exitCode = 2;
    });
}
/* c8 ignore stop */
