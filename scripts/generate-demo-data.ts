/**
 * Regenerates src/lib/demo/demo-data.json from the scan-engine FIXTURES only.
 * Run: npx tsx scripts/generate-demo-data.ts
 * Forces fixture mode, never calls AWS, and writes no scan-run store
 * into the repo (the process runs from a temp working directory).
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OUT = join(__dirname, "../src/lib/demo/demo-data.json");
process.chdir(mkdtempSync(join(tmpdir(), "sightline-demo-")));
for (const k of ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE"]) {
  delete process.env[k];
}

async function main() {
  const { runScan } = await import("../src/lib/scan-engine");
  const org = await runScan({ forceFixtures: true, scope: "organization" });
  const single = await runScan({ forceFixtures: true, scope: "account" });
  if (org.mode !== "fixture" || single.mode !== "fixture") {
    throw new Error("Demo data must be generated from fixtures only");
  }
  // UI shows evidence summaries only; drop raw API payloads to keep the bundle small.
  const stripRaw = <T,>(e: T): T =>
    e && typeof e === "object" && "raw" in (e as object) ? { ...(e as object), raw: undefined } as T : e;
  const result = {
    ...org,
    findings: org.findings.map((f) => ({ ...f, evidence: stripRaw(f.evidence) })),
    opportunities: org.opportunities.map((o) => ({ ...o, evidence: o.evidence.map(stripRaw) })),
    // Sample AI spend: keep summary/usage/opportunities; per-day records are not needed by the UI.
    ...(org.aiSpend ? { aiSpend: { ...org.aiSpend, records: [] } } : {}),
  };
  // result.scanRun is the first history entry; only the extra runs are stored.
  const out = { generatedFrom: "fixtures", result, extraRuns: [single.scanRun] };
  writeFileSync(OUT, JSON.stringify(out) + "\n");
  console.log(`demo data: ${org.opportunities.length} opportunities, ${result.findings.length} findings`);
}

void main();
