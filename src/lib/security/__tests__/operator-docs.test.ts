import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

function sources(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) { if (n !== "__tests__" && n !== "node_modules") sources(p, out); }
    else if (/\.(ts|tsx)$/.test(n)) out.push(p);
  }
  return out;
}

describe("operator runbook", () => {
  const doc = readFileSync("docs/operations/runbook.md", "utf8");
  it("documents every SIGHTLINE_* variable the app reads", () => {
    const vars = new Set<string>();
    for (const f of sources("src")) for (const m of readFileSync(f, "utf8").matchAll(/SIGHTLINE_[A-Z0-9_]*[A-Z0-9](?![_$A-Z0-9])/g)) vars.add(m[0]);
    const missing = [...vars].filter((v) => !doc.includes(`\`${v}\``) && true);
    assert.deepEqual(missing, [], `add to docs/operations/runbook.md: ${missing.join(", ")}`);
  });
  it("covers deploy, upgrade, backup, rotation, host list and incidents, and every migration is additive", () => {
    for (const h of ["## 1. Deploy", "## 2. Upgrade", "## 3. Backup and restore", "## 4. Key rotation", "## 5. Self-hosted git host list", "## 6. Incident response"]) assert.ok(doc.includes(h), h);
    for (const f of readdirSync("db/migrations")) assert.ok(!/\b(DROP\s+(TABLE|COLUMN|INDEX|SCHEMA)|TRUNCATE)\b|ALTER\s+TABLE\s+\w+\s+DROP\b/i.test(readFileSync(path.join("db/migrations", f), "utf8")), `${f} is not additive`);
  });
});
