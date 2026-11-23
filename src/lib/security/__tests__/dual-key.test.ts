import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "crypto";
import { openSecret, sealSecret, setKmsClientForTests, type KmsLike } from "@/lib/security/secret-box";

const KEYS = ["SIGHTLINE_KMS_KEY_ID", "SIGHTLINE_KMS_KEY_ID_PREVIOUS", "SIGHTLINE_ENCRYPTION_KEY", "SIGHTLINE_ENCRYPTION_KEY_PREVIOUS", "SIGHTLINE_API_SECRET"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  setKmsClientForTests(undefined);
});
const key = () => randomBytes(32).toString("base64");
const clear = () => KEYS.forEach((k) => delete process.env[k]);

/** Mock KMS: each key id wraps data keys with its own XOR pad; decrypting with the wrong id fails. */
function mockKms(): KmsLike {
  const pad = (id: string) => Buffer.from(id.padEnd(32, "#").slice(0, 32));
  return {
    async generateDataKey({ keyId }) {
      const dk = randomBytes(32);
      return { plaintext: dk, ciphertextBlob: Buffer.concat([Buffer.from(`${keyId}|`), Buffer.from(dk.map((b, i) => b ^ pad(keyId)[i]!))]) };
    },
    async decrypt({ keyId, ciphertextBlob }) {
      const s = Buffer.from(ciphertextBlob);
      const bar = s.indexOf("|");
      if (s.subarray(0, bar).toString() !== keyId) throw new Error("IncorrectKeyException");
      return { plaintext: Buffer.from(s.subarray(bar + 1).map((b, i) => b ^ pad(keyId)[i]!)) };
    },
  };
}

describe("dual-key reads", () => {
  it("local key rotation: old values open with the previous key and are flagged for rewrite", async () => {
    clear();
    const old = key();
    process.env.SIGHTLINE_ENCRYPTION_KEY = old;
    const sealed = await sealSecret("hunter2", "llm-api-key");
    process.env.SIGHTLINE_ENCRYPTION_KEY = key();
    await assert.rejects(openSecret(sealed, "llm-api-key"), /Could not decrypt/);
    process.env.SIGHTLINE_ENCRYPTION_KEY_PREVIOUS = `${key()},${old}`;
    assert.deepEqual(await openSecret(sealed, "llm-api-key"), { value: "hunter2", migrated: true });
    const fresh = await sealSecret("hunter3", "llm-api-key");
    assert.deepEqual(await openSecret(fresh, "llm-api-key"), { value: "hunter3", migrated: false });
    await assert.rejects(openSecret(sealed, "other-purpose"), /Could not decrypt/);
  });
  it("moving off the derived key: values sealed from the API secret still open", async () => {
    clear();
    process.env.SIGHTLINE_API_SECRET = "x".repeat(40);
    const sealed = await sealSecret("v", "p");
    process.env.SIGHTLINE_ENCRYPTION_KEY = key();
    assert.deepEqual(await openSecret(sealed, "p"), { value: "v", migrated: true });
  });
  it("KMS key change: previous key ids are tried for reads only", async () => {
    clear();
    setKmsClientForTests(mockKms());
    process.env.SIGHTLINE_KMS_KEY_ID = "alias/old";
    const sealed = await sealSecret("s3cret", "p");
    process.env.SIGHTLINE_KMS_KEY_ID = "alias/new";
    await assert.rejects(openSecret(sealed, "p"), /KMS could not decrypt/);
    process.env.SIGHTLINE_KMS_KEY_ID_PREVIOUS = "alias/old";
    assert.deepEqual(await openSecret(sealed, "p"), { value: "s3cret", migrated: true });
    const fresh = await sealSecret("n", "p");
    assert.ok(fresh.includes(Buffer.from("alias/new|").toString("base64").slice(0, 8)));
    assert.deepEqual(await openSecret(fresh, "p"), { value: "n", migrated: false });
  });
  it("local values read while KMS is current are flagged for rewrite", async () => {
    clear();
    const k = key();
    process.env.SIGHTLINE_ENCRYPTION_KEY = k;
    const sealed = await sealSecret("v", "p");
    setKmsClientForTests(mockKms());
    process.env.SIGHTLINE_KMS_KEY_ID = "alias/new";
    assert.deepEqual(await openSecret(sealed, "p"), { value: "v", migrated: true });
  });
});
