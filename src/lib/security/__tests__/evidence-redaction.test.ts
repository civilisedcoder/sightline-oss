import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { checkDir, findLeaks, pngMetadataChunks, redactText } from "../../../../scripts/redact-evidence.mjs";

const EVIDENCE = join(process.cwd(), "docs", "test-evidence");

describe("test evidence has no account-specific data", () => {
  // The community export (npm run oss:export) leaves docs/test-evidence out.
  it("docs/test-evidence passes the leak check (12-digit IDs, ARNs, IPs, resource IDs, PNG metadata)", { skip: !existsSync(EVIDENCE) && "no docs/test-evidence in this tree" }, () => {
    const problems = checkDir(EVIDENCE, {});
    assert.deepEqual(problems, [], `Leaks found:\n${problems.join("\n")}`);
  });
});

describe("redact-evidence rules", () => {
  // Synthetic values only (built at runtime so this file itself stays clean).
  const acct = ["4321", "8765", "1098"].join("");
  const sample = [
    `account ${acct}`,
    `arn:aws:iam::${acct}:role/SomeRole`,
    `vol-${"0123456789abcdef0"} snap-${"0fedcba987654321"} eipalloc-${"0a1b2c3d4e5f60718"} i-${"0123456789abcdef"}`,
    `ip ${[18, 1, 2, 3].join(".")}`,
    "masked ********1098 and 1234…1098",
    "mail someone@example.org",
    `conn-${"12345678-1234-1234-1234-123456789abc"}`,
  ].join("\n");

  it("finds every planted leak", () => {
    const rules = new Set(findLeaks(sample, {}).map((h) => h.rule));
    for (const r of ["account-id", "arn", "resource-id", "ipv4", "masked-suffix", "ellipsis-account", "email", "uuid"]) assert.ok(rules.has(r), r);
  });

  it("redaction is complete and idempotent, and keeps harmless numbers", () => {
    const out = redactText(sample, {});
    assert.deepEqual(findLeaks(out, {}), []);
    assert.equal(redactText(out, {}), out);
    const harmless = "Kubernetes 1.33, postgres 18.3, $73/mo, 127.0.0.1, 20 GiB";
    assert.equal(redactText(harmless, {}), harmless);
  });

  it("scrubs REDACT_EXTRA literals", () => {
    assert.equal(redactText("eid=zz-secret-ish", { REDACT_EXTRA: "zz-secret-ish" }), "eid=[REDACTED]");
  });

  it("detects PNG metadata chunks", () => {
    const sig = Buffer.from("89504e470d0a1a0a", "hex");
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      return Buffer.concat([len, Buffer.from(type, "latin1"), data, Buffer.alloc(4)]);
    };
    const withText = Buffer.concat([sig, chunk("tEXt", Buffer.from("Author\0x")), chunk("IEND", Buffer.alloc(0))]);
    const clean = Buffer.concat([sig, chunk("IEND", Buffer.alloc(0))]);
    assert.deepEqual(pngMetadataChunks(withText), ["tEXt"]);
    assert.deepEqual(pngMetadataChunks(clean), []);
  });
});
