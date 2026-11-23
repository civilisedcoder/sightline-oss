/**
 * Open-core boundary check. Core code (everything outside ee/) never imports
 * ee/: no "@ee/…" and no relative "../ee/…" specifiers. The only way in is the
 * plugin seam:
 *  - "@ee-entry/plugin" (server: routes, MCP tools, jobs, data hooks), loaded only by
 *    src/lib/plugins/ee.ts, and
 *  - "@ee-entry/ui" (client UI slots), imported only by src/app/_components/plugins/EeSlot.tsx.
 * "@ee-entry/*" resolves to ee/entry/* when ee/ is present and falls back to
 * the no-op stubs in src/lib/plugins/no-ee/* when it is absent (tsconfig "paths"
 * lists ee/entry first, then the stub), so the core builds and
 * tests with ee/ deleted (npm run check:oss proves it). ESLint enforces the
 * same rule in the editor (eslint.config.mjs, no-restricted-imports).
 * Run: npx tsx scripts/check-ee-boundary.ts (also run by the licensing tests).
 */
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export interface BoundaryReport {
  /** Core files importing ee/ directly. Must be empty. */
  violations: string[];
  /** Core files importing a plugin alias. */
  pluginImporters: string[];
  /** Plugin alias imports outside the two seam files. Must be empty. */
  strayPluginImports: string[];
}

const SPEC_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\(\s*)["']([^"']+)["']/g;

/** True when an import specifier in `file` (repo-relative) points into ee/. */
export function importsEe(file: string, spec: string): boolean {
  if (spec === "@ee" || spec.startsWith("@ee/")) return true;
  if (!spec.startsWith(".")) return false;
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
  return target === "ee" || target.startsWith("ee/");
}
const PLUGIN_IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']@ee-entry\/[^"']*["']/;
export const PLUGIN_SEAMS = ["src/lib/plugins/ee.ts", "src/app/_components/plugins/EeSlot.tsx"];

export function checkBoundary(cwd = process.cwd()): BoundaryReport {
  const files = execSync("git ls-files --cached --others --exclude-standard", { cwd, encoding: "utf8" })
    .split("\n")
    .filter((f) => /\.(ts|tsx|mjs|cjs|js)$/.test(f) && !f.startsWith("ee/") && !f.includes("/dist/") && !f.includes("node_modules/") && existsSync(`${cwd}/${f}`));
  const r: BoundaryReport = { violations: [], pluginImporters: [], strayPluginImports: [] };
  for (const f of files) {
    const src = readFileSync(`${cwd}/${f}`, "utf8");
    if ([...src.matchAll(SPEC_RE)].some((m) => importsEe(f, m[1]!))) r.violations.push(f);
    if (PLUGIN_IMPORT_RE.test(src)) {
      r.pluginImporters.push(f);
      if (!PLUGIN_SEAMS.includes(f)) r.strayPluginImports.push(f);
    }
  }
  return r;
}

if (process.argv[1]?.endsWith("check-ee-boundary.ts")) {
  const r = checkBoundary();
  console.log(`core files importing ee/: ${r.violations.length}; plugin seams: ${r.pluginImporters.join(", ")}`);
  for (const v of r.violations) console.error(`not allowed: ${v} imports ee/ (go through src/lib/plugins instead)`);
  for (const s of r.strayPluginImports) console.error(`not allowed: ${s} imports a plugin alias; only ${PLUGIN_SEAMS.join(" and ")} may`);
  if (r.violations.length || r.strayPluginImports.length) process.exit(1);
}
