import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEMO_RESULT, DEMO_RUNS, DEMO_SOURCE } from "../index";
import { ORG_FIXTURE } from "../../scan-engine/org-fixtures";

test("demo data comes from fixtures only", () => {
  assert.equal(DEMO_SOURCE, "fixtures");
  assert.equal(DEMO_RESULT.mode, "fixture");
  for (const run of DEMO_RUNS) assert.equal(run.mode, "fixture");
});

test("demo data only references fixture accounts", () => {
  const known = new Set<string>([ORG_FIXTURE.managementAccountId, ...ORG_FIXTURE.accounts.map((a) => a.accountId), "123456789012"]);
  for (const o of DEMO_RESULT.opportunities) assert.ok(known.has(o.resource.accountId), o.resource.accountId);
  for (const f of DEMO_RESULT.findings) assert.ok(known.has(f.accountId), f.accountId);
});

test("demo data contains no secrets or external ids", () => {
  const text = readFileSync(join(__dirname, "../demo-data.json"), "utf8");
  assert.doesNotMatch(text, /"externalId"\s*:/i);
  assert.doesNotMatch(text, /AKIA[0-9A-Z]{16}/);
  assert.doesNotMatch(text, /secretAccessKey|sessionToken/i);
});

test("demo opportunities have money + evidence for the UI", () => {
  assert.ok(DEMO_RESULT.opportunities.length > 0);
  assert.ok((DEMO_RESULT.costSummary?.potentialMonthlySaving ?? 0) > 0);
  for (const o of DEMO_RESULT.opportunities) assert.ok(o.evidence.length > 0, o.id);
});
