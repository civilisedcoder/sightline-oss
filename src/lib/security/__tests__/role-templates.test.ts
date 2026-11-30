import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { EXCEPTIONS, nonReadActions, permissionsDoc, ROLE_TEMPLATES, templateActions } from "../../../../scripts/generate-permissions-doc";

describe("IAM role templates are least privilege", () => {
  it("grant only read actions plus the documented exceptions", () => {
    for (const t of ROLE_TEMPLATES) {
      const actions = templateActions(t.file);
      assert.ok(actions.length > 0, `${t.file}: no actions found`);
      for (const a of nonReadActions(actions)) assert.ok(a in EXCEPTIONS, `${t.file} grants ${a}, which is neither a read nor a documented exception`);
      assert.ok(!actions.some((a) => a.endsWith(":*")), `${t.file}: wildcard action`);
    }
  });

  it("docs/permissions.md is current (npm run permissions-doc)", () => {
    assert.equal(readFileSync("docs/permissions.md", "utf8"), permissionsDoc());
  });
});
