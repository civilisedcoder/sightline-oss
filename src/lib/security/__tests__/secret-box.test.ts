import { describe, it, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, randomBytes } from "crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import {
  SecretBoxError,
  canEncrypt,
  isSealed,
  openSecret,
  sealSecret,
  secretBoxMode,
  setKmsClientForTests,
  type KmsLike,
} from "@/lib/security/secret-box";

const ENV = ["SIGHTLINE_API_SECRET", "SIGHTLINE_ENCRYPTION_KEY", "SIGHTLINE_KMS_KEY_ID", "SIGHTLINE_LLM_STORE"];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
function restore() {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  setKmsClientForTests(undefined);
}

/** KMS mock: "encrypts" data keys with a master key and checks context + key id. */
function mockKms(keyId: string) {
  const master = randomBytes(32);
  const calls: string[] = [];
  const ctxStr = (c: Record<string, string>) => JSON.stringify(Object.entries(c).sort());
  const kms: KmsLike = {
    async generateDataKey({ keyId: k, encryptionContext }) {
      assert.equal(k, keyId);
      calls.push(`gen:${encryptionContext.purpose}`);
      const dk = randomBytes(32);
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", master, iv);
      c.setAAD(Buffer.from(ctxStr(encryptionContext)));
      const ct = Buffer.concat([c.update(dk), c.final()]);
      return { plaintext: dk, ciphertextBlob: Buffer.concat([iv, c.getAuthTag(), ct]) };
    },
    async decrypt({ keyId: k, ciphertextBlob, encryptionContext }) {
      assert.equal(k, keyId);
      calls.push(`dec:${encryptionContext.purpose}`);
      const b = Buffer.from(ciphertextBlob);
      const d = createDecipheriv("aes-256-gcm", master, b.subarray(0, 12));
      d.setAAD(Buffer.from(ctxStr(encryptionContext)));
      d.setAuthTag(b.subarray(12, 28));
      return { plaintext: Buffer.concat([d.update(b.subarray(28)), d.final()]) };
    },
  };
  return { kms, calls };
}

describe("SecretBox", () => {
  afterEach(restore);

  it("local key: AES-256-GCM round trip, random IVs, purpose-bound", async () => {
    delete process.env.SIGHTLINE_KMS_KEY_ID;
    process.env.SIGHTLINE_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    assert.equal(secretBoxMode(), "local-key");
    const a = await sealSecret("sk-live-ABCD1234", "llm-api-key");
    const b = await sealSecret("sk-live-ABCD1234", "llm-api-key");
    assert.ok(isSealed(a) && a.startsWith("sl1:local:"));
    assert.notEqual(a, b);
    assert.ok(!a.includes("ABCD1234"));
    assert.deepEqual(await openSecret(a, "llm-api-key"), { value: "sk-live-ABCD1234", migrated: false });
    await assert.rejects(openSecret(a, "external-id"), SecretBoxError);
    const parts = a.split(":");
    parts[4] = Buffer.from("tampered").toString("base64");
    await assert.rejects(openSecret(parts.join(":"), "llm-api-key"), SecretBoxError);
    process.env.SIGHTLINE_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    await assert.rejects(openSecret(a, "llm-api-key"), SecretBoxError, "wrong key");
  });

  it("rejects malformed SIGHTLINE_ENCRYPTION_KEY", async () => {
    process.env.SIGHTLINE_ENCRYPTION_KEY = Buffer.from("short").toString("base64");
    await assert.rejects(sealSecret("x", "p"), /32 bytes/);
  });

  it("derives a key from SIGHTLINE_API_SECRET via HKDF when no key is set", async () => {
    delete process.env.SIGHTLINE_ENCRYPTION_KEY;
    delete process.env.SIGHTLINE_KMS_KEY_ID;
    process.env.SIGHTLINE_API_SECRET = "api-secret-for-hkdf";
    assert.equal(secretBoxMode(), "derived");
    const s = await sealSecret("ext-id-9999", "external-id");
    assert.equal((await openSecret(s, "external-id")).value, "ext-id-9999");
    delete process.env.SIGHTLINE_API_SECRET;
    assert.equal(canEncrypt(), false);
    await assert.rejects(openSecret(s, "external-id"), SecretBoxError);
  });

  it("KMS envelope encryption (mocked) with encryption context", async () => {
    const keyId = "arn:aws:kms:eu-west-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab";
    process.env.SIGHTLINE_KMS_KEY_ID = keyId;
    const { kms, calls } = mockKms(keyId);
    setKmsClientForTests(kms);
    assert.equal(secretBoxMode(), "kms");
    const s = await sealSecret("sk-or-v1-XYZ7", "llm-api-key");
    assert.ok(s.startsWith("sl1:kms:"));
    assert.equal(s.split(":").length, 6);
    assert.equal((await openSecret(s, "llm-api-key")).value, "sk-or-v1-XYZ7");
    assert.deepEqual(calls, ["gen:llm-api-key", "dec:llm-api-key"]);
    await assert.rejects(openSecret(s, "external-id"), SecretBoxError, "context mismatch fails in KMS");
    delete process.env.SIGHTLINE_KMS_KEY_ID;
    await assert.rejects(openSecret(s, "llm-api-key"), /SIGHTLINE_KMS_KEY_ID/);
  });

  it("passes legacy plaintext through flagged for migration", async () => {
    assert.deepEqual(await openSecret("plain-old-value", "x"), { value: "plain-old-value", migrated: true, plaintext: true });
    await assert.rejects(openSecret("sl1:weird:aa", "x"), SecretBoxError);
  });
});

describe("at-rest migration of stored secrets", () => {
  const originalCwd = process.cwd();
  let dir = "";
  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "sightline-secretbox-"));
    process.chdir(dir);
  });
  after(async () => {
    process.chdir(originalCwd);
    await rm(dir, { recursive: true, force: true });
    restore();
  });

  it("LLM API key: plaintext file is re-written sealed; key stays usable and masked", async () => {
    process.env.SIGHTLINE_API_SECRET = "migrate-secret";
    delete process.env.SIGHTLINE_ENCRYPTION_KEY;
    delete process.env.SIGHTLINE_KMS_KEY_ID;
    delete process.env.SIGHTLINE_LLM_STORE;
    await mkdir(path.join(dir, ".data"), { recursive: true });
    const file = path.join(dir, ".data", "llm-config.json");
    await writeFile(file, JSON.stringify({ provider: "openai", apiKey: "sk-plain-KEY-9876" }));
    const cfg = await import("@/lib/llm/config");
    cfg.resetLlmSettingsCache();
    assert.equal((await cfg.resolveLlmConfig()).apiKey, "sk-plain-KEY-9876");
    const raw = await readFile(file, "utf8");
    assert.ok(!raw.includes("sk-plain-KEY-9876"), "no plaintext on disk after migration");
    assert.match(JSON.parse(raw).apiKeySealed, /^sl1:local:/);
    cfg.resetLlmSettingsCache();
    const pub = await cfg.getPublicLlmConfig();
    assert.equal(pub.apiKeyMasked, "****9876");
    assert.ok(!JSON.stringify(pub).includes("sk-plain"));
    // Saving keeps it sealed.
    await cfg.saveLlmSettings({ apiKey: "sk-new-KEY-1111" });
    assert.ok(!(await readFile(file, "utf8")).includes("sk-new-KEY-1111"));
    cfg.resetLlmSettingsCache();
    assert.equal((await cfg.resolveLlmConfig()).apiKey, "sk-new-KEY-1111");
    process.env.SIGHTLINE_LLM_STORE = "memory";
    cfg.resetLlmSettingsCache();
  });

  it("connection External IDs: plaintext migrated, saved sealed, masked in lists", async () => {
    process.env.SIGHTLINE_API_SECRET = "migrate-secret";
    const file = path.join(dir, ".data", "connections.json");
    await writeFile(
      file,
      JSON.stringify({
        activeConnectionId: "c1",
        connections: [{ id: "c1", roleArn: "arn:aws:iam::123456789012:role/R", externalId: "plain-ext-id-wxyz", region: "eu-west-1", createdAt: "x", updatedAt: "x" }],
      })
    );
    const store = await import("@/lib/connect/store");
    assert.equal((await store.getActiveConnection())?.externalId, "plain-ext-id-wxyz");
    const raw = await readFile(file, "utf8");
    assert.ok(!raw.includes("plain-ext-id-wxyz"));
    assert.match(JSON.parse(raw).connections[0].externalId, /^sl1:/);
    const [pub] = await store.listConnections();
    assert.equal(pub?.externalIdMasked, "****wxyz");
    await store.saveConnection({ roleArn: "arn:aws:iam::123456789012:role/R2", externalId: "second-ext-id-5678", region: "us-east-1" });
    assert.ok(!(await readFile(file, "utf8")).includes("second-ext-id-5678"));
    assert.equal((await store.getActiveConnection())?.externalId, "second-ext-id-5678");
  });
});
