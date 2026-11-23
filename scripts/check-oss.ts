/**
 * npm run check:oss — proves the AGPL core stands alone. Copies the working tree
 * (tracked and untracked, not ignored) WITHOUT ee/ into a temp directory, hard-links
 * node_modules (or runs npm ci), and runs there: the boundary check, tsc, eslint, next build and
 * the core unit tests (no licence). Exits non-zero on the first failure.
 *   --keep        keep the temp copy (path is printed)
 *   --skip-build  skip `next build` (quicker local loop)
 */
import { execFileSync, execSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Files that make up the OSS core: everything git would ship, minus ee/ (and any ee/ path nested elsewhere). */
export function ossFiles(cwd = process.cwd()): string[] {
  return execSync("git ls-files --cached --others --exclude-standard -z", { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter((f) => f && !f.startsWith("ee/") && f !== "ee" && existsSync(path.join(cwd, f)));
}

export const OSS_STEPS: { name: string; cmd: string[]; build?: boolean }[] = [
  { name: "no ee/ in the copy", cmd: ["node", "-e", "if (require('fs').existsSync('ee')) { console.error('ee/ present'); process.exit(1) }"] },
  { name: "boundary check", cmd: ["npx", "tsx", "scripts/check-ee-boundary.ts"] },
  { name: "plugin aliases fall back to the stubs", cmd: ["npx", "tsx", "-e", "import('@/lib/plugins/ee').then(async (m) => { if (await m.hasEe()) { console.error('ee plugin loaded without ee/'); process.exit(1) } console.log('loadEe() -> null'); process.exit(0) })"] },
  { name: "typecheck", cmd: ["npx", "tsc", "--noEmit", "-p", "."] },
  { name: "lint", cmd: ["npx", "eslint", "."] },
  { name: "build", cmd: ["npx", "next", "build"], build: true },
  { name: "core unit tests (no licence)", cmd: ["npm", "run", "test:core"] },
];

/** node_modules for a copy: hard links (fast, no network; Turbopack refuses a node_modules symlink that points outside the project root), else `npm ci`. */
export function linkNodeModules(root: string, dir: string): void {
  const linked = spawnSync("cp", ["-al", path.join(root, "node_modules"), path.join(dir, "node_modules")], { stdio: "ignore" }).status === 0;
  if (!linked) {
    rmSync(path.join(dir, "node_modules"), { recursive: true, force: true });
    console.log("check:oss: hard links unavailable, running npm ci");
    execFileSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: dir, stdio: "inherit" });
  }
}

/** Runs OSS_STEPS in `dir` (which must have node_modules). Returns the failed step's name, or null. */
export function runOssSteps(dir: string, opts: { skipBuild?: boolean } = {}): string | null {
  for (const s of OSS_STEPS) {
    if (s.build && opts.skipBuild) {
      console.log(`check:oss: - ${s.name} (skipped)`);
      continue;
    }
    console.log(`check:oss: > ${s.name}: ${s.cmd.join(" ")}`);
    const r = spawnSync(s.cmd[0]!, s.cmd.slice(1), { cwd: dir, stdio: "inherit", env: { ...process.env, SIGHTLINE_LICENSE_KEY: "", SIGHTLINE_LICENSE_FILE: "", NEXT_TELEMETRY_DISABLED: "1" } });
    if (r.status !== 0) return s.name;
    console.log(`check:oss: ok ${s.name}`);
  }
  return null;
}

function main() {
  const root = process.cwd();
  const keep = process.argv.includes("--keep");
  const skipBuild = process.argv.includes("--skip-build");
  const dir = mkdtempSync(path.join(os.tmpdir(), "sightline-oss-"));
  console.log(`check:oss: copying the core (no ee/) to ${dir}`);
  let n = 0;
  for (const f of ossFiles(root)) {
    const to = path.join(dir, f);
    mkdirSync(path.dirname(to), { recursive: true });
    cpSync(path.join(root, f), to, { dereference: false });
    n++;
  }
  linkNodeModules(root, dir);
  // A git repo so scripts that use `git ls-files` see the OSS tree only.
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["add", "-A"], { cwd: dir });
  console.log(`check:oss: ${n} files`);
  const failed = runOssSteps(dir, { skipBuild });
  if (keep || failed) console.log(`check:oss: copy kept at ${dir}`);
  else rmSync(dir, { recursive: true, force: true });
  if (failed) {
    console.error(`check:oss: FAILED at "${failed}"`);
    process.exit(1);
  }
  console.log("check:oss: the core builds, lints, typechecks and passes its tests without ee/");
}

if (process.argv[1]?.endsWith("check-oss.ts")) main();
