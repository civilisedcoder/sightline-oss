/**
 * SecretBox: encrypts small secrets at rest (LLM API keys, External IDs).
 *
 * Key selection (first match wins):
 *  1. SIGHTLINE_KMS_KEY_ID: envelope encryption. KMS GenerateDataKey gives a
 *     fresh AES-256 data key per value; we encrypt locally with AES-256-GCM and
 *     store only the KMS-encrypted data key. Encryption context:
 *     { app: "sightline", purpose }.
 *  2. SIGHTLINE_ENCRYPTION_KEY: base64 of 32 random bytes, AES-256-GCM.
 *  3. Derived from SIGHTLINE_API_SECRET with HKDF-SHA256 (logs a one-time
 *     warning: rotating the API secret makes stored values unreadable).
 *
 * Dual-key reads (rotation): SIGHTLINE_ENCRYPTION_KEY_PREVIOUS (comma-separated
 * base64 keys) and SIGHTLINE_KMS_KEY_ID_PREVIOUS (comma-separated key ids)
 * are tried after the current key, for reads only; new values always use
 * the current key. A value opened with a previous key (or a local value
 * read while KMS is current) returns `migrated: true` so callers rewrite it.
 * When SIGHTLINE_ENCRYPTION_KEY is set, the key derived from
 * SIGHTLINE_API_SECRET is also tried, so moving off the derived key is safe.
 *
 * Stored formats (all base64 fields):
 *   sl1:local:<iv>:<tag>:<ciphertext>
 *   sl1:kms:<encryptedDataKey>:<iv>:<tag>:<ciphertext>
 * Values without the `sl1:` prefix are legacy plaintext; `openSecret` returns
 * them with `migrated: true` so callers can rewrite them encrypted.
 * Never log plaintext or keys.
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "crypto";
import { awsConfig } from "@/lib/aws/endpoint";

export const SECRET_PREFIX = "sl1:";

export class SecretBoxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretBoxError";
  }
}

/** Minimal KMS surface (lets tests inject a mock). */
export interface KmsLike {
  generateDataKey(input: {
    keyId: string;
    encryptionContext: Record<string, string>;
  }): Promise<{ plaintext: Uint8Array; ciphertextBlob: Uint8Array }>;
  decrypt(input: {
    keyId: string;
    ciphertextBlob: Uint8Array;
    encryptionContext: Record<string, string>;
  }): Promise<{ plaintext: Uint8Array }>;
}

let kmsOverride: KmsLike | undefined;
let kmsDefault: KmsLike | undefined;
let warnedDerived = false;

/** Test hook: replace the KMS client (undefined restores the real one). */
export function setKmsClientForTests(client: KmsLike | undefined): void {
  kmsOverride = client;
}

async function kmsClient(): Promise<KmsLike> {
  if (kmsOverride) return kmsOverride;
  if (!kmsDefault) {
    const { KMSClient, GenerateDataKeyCommand, DecryptCommand } = await import("@aws-sdk/client-kms");
    const region = process.env.SIGHTLINE_KMS_REGION || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION;
    const client = new KMSClient(awsConfig(region ? { region } : {}));
    kmsDefault = {
      async generateDataKey({ keyId, encryptionContext }) {
        const out = await client.send(
          new GenerateDataKeyCommand({ KeyId: keyId, KeySpec: "AES_256", EncryptionContext: encryptionContext })
        );
        if (!out.Plaintext || !out.CiphertextBlob) throw new SecretBoxError("KMS GenerateDataKey returned no key");
        return { plaintext: out.Plaintext, ciphertextBlob: out.CiphertextBlob };
      },
      async decrypt({ keyId, ciphertextBlob, encryptionContext }) {
        const out = await client.send(
          new DecryptCommand({ KeyId: keyId, CiphertextBlob: ciphertextBlob, EncryptionContext: encryptionContext })
        );
        if (!out.Plaintext) throw new SecretBoxError("KMS Decrypt returned no key");
        return { plaintext: out.Plaintext };
      },
    };
  }
  return kmsDefault;
}

function kmsKeyId(): string | undefined {
  return process.env.SIGHTLINE_KMS_KEY_ID?.trim() || undefined;
}

export type SecretBoxMode = "kms" | "local-key" | "derived" | "none";

/** Which key source would be used for new values. */
export function secretBoxMode(): SecretBoxMode {
  if (kmsKeyId()) return "kms";
  if (process.env.SIGHTLINE_ENCRYPTION_KEY?.trim()) return "local-key";
  if (process.env.SIGHTLINE_API_SECRET?.trim()) return "derived";
  return "none";
}

/** True when new values can be encrypted. */
export function canEncrypt(): boolean {
  return secretBoxMode() !== "none";
}

function localKey(): Buffer {
  const raw = process.env.SIGHTLINE_ENCRYPTION_KEY?.trim();
  if (raw) {
    const key = Buffer.from(raw, "base64");
    if (key.length !== 32) {
      throw new SecretBoxError("SIGHTLINE_ENCRYPTION_KEY must be base64 of exactly 32 bytes");
    }
    return key;
  }
  const secret = process.env.SIGHTLINE_API_SECRET?.trim();
  if (!secret) {
    throw new SecretBoxError(
      "No encryption key: set SIGHTLINE_KMS_KEY_ID, SIGHTLINE_ENCRYPTION_KEY or SIGHTLINE_API_SECRET"
    );
  }
  if (!warnedDerived) {
    warnedDerived = true;
    console.warn(
      "[sightline] SecretBox: deriving the at-rest encryption key from SIGHTLINE_API_SECRET. " +
        "Set SIGHTLINE_ENCRYPTION_KEY (base64, 32 bytes) or SIGHTLINE_KMS_KEY_ID; rotating the API secret " +
        "would otherwise make stored secrets unreadable."
    );
  }
  return Buffer.from(hkdfSync("sha256", secret, "sightline-secretbox-v1", "local-at-rest-key", 32));
}

const list = (v: string | undefined) => (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);

/** Keys a local value may have been sealed with: current first, then previous ones. */
function localKeysForRead(): { key: Buffer; current: boolean }[] {
  const out: { key: Buffer; current: boolean }[] = [];
  try {
    out.push({ key: localKey(), current: secretBoxMode() !== "kms" });
  } catch (e) {
    if (!list(process.env.SIGHTLINE_ENCRYPTION_KEY_PREVIOUS).length) throw e;
  }
  for (const raw of list(process.env.SIGHTLINE_ENCRYPTION_KEY_PREVIOUS)) {
    const key = Buffer.from(raw, "base64");
    if (key.length !== 32) throw new SecretBoxError("SIGHTLINE_ENCRYPTION_KEY_PREVIOUS entries must be base64 of exactly 32 bytes");
    out.push({ key, current: false });
  }
  const secret = process.env.SIGHTLINE_API_SECRET?.trim();
  if (process.env.SIGHTLINE_ENCRYPTION_KEY?.trim() && secret) out.push({ key: Buffer.from(hkdfSync("sha256", secret, "sightline-secretbox-v1", "local-at-rest-key", 32)), current: false });
  return out;
}

function aad(purpose: string): Buffer {
  return Buffer.from(`sightline:${purpose}`, "utf8");
}

function context(purpose: string): Record<string, string> {
  return { app: "sightline", purpose };
}

function gcmEncrypt(key: Uint8Array, plaintext: string, purpose: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(purpose));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), ct };
}

function gcmDecrypt(key: Uint8Array, iv: Buffer, tag: Buffer, ct: Buffer, purpose: string): string {
  try {
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAAD(aad(purpose));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
  } catch {
    throw new SecretBoxError("Could not decrypt stored secret (wrong key, purpose or tampered value)");
  }
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const unb64 = (s: string) => Buffer.from(s, "base64");

export function isSealed(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(SECRET_PREFIX);
}

/** Encrypt `plaintext` for `purpose` (e.g. "llm-api-key", "external-id"). */
export async function sealSecret(plaintext: string, purpose: string): Promise<string> {
  const keyId = kmsKeyId();
  if (keyId) {
    const kms = await kmsClient();
    const dk = await kms.generateDataKey({ keyId, encryptionContext: context(purpose) });
    const key = Buffer.from(dk.plaintext);
    try {
      const { iv, tag, ct } = gcmEncrypt(key, plaintext, purpose);
      return `${SECRET_PREFIX}kms:${b64(dk.ciphertextBlob)}:${b64(iv)}:${b64(tag)}:${b64(ct)}`;
    } finally {
      key.fill(0);
    }
  }
  const { iv, tag, ct } = gcmEncrypt(localKey(), plaintext, purpose);
  return `${SECRET_PREFIX}local:${b64(iv)}:${b64(tag)}:${b64(ct)}`;
}

export interface OpenedSecret {
  value: string;
  /** True when the value should be rewritten: legacy plaintext, or sealed with a previous key. */
  migrated: boolean;
  /** True only for legacy plaintext (never sealed). */
  plaintext?: boolean;
}

/** Decrypt a value from `sealSecret`; legacy plaintext passes through with migrated=true. */
export async function openSecret(stored: string, purpose: string): Promise<OpenedSecret> {
  if (!isSealed(stored)) return { value: stored, migrated: true, plaintext: true };
  const parts = stored.slice(SECRET_PREFIX.length).split(":");
  if (parts[0] === "local" && parts.length === 4) {
    const [, iv, tag, ct] = parts as [string, string, string, string];
    for (const k of localKeysForRead()) {
      try {
        return { value: gcmDecrypt(k.key, unb64(iv), unb64(tag), unb64(ct), purpose), migrated: !k.current };
      } catch {
        // try the next key
      }
    }
    throw new SecretBoxError("Could not decrypt stored secret (wrong key, purpose or tampered value)");
  }
  if (parts[0] === "kms" && parts.length === 5) {
    const [, edk, iv, tag, ct] = parts as [string, string, string, string, string];
    const current = kmsKeyId();
    const ids = [...(current ? [current] : []), ...list(process.env.SIGHTLINE_KMS_KEY_ID_PREVIOUS)];
    if (!ids.length) throw new SecretBoxError("Stored secret is KMS-encrypted but SIGHTLINE_KMS_KEY_ID is not set");
    const kms = await kmsClient();
    let key: Buffer | undefined;
    let usedCurrent = false;
    for (const keyId of ids) {
      try {
        key = Buffer.from((await kms.decrypt({ keyId, ciphertextBlob: unb64(edk), encryptionContext: context(purpose) })).plaintext);
        usedCurrent = keyId === current;
        break;
      } catch (err) {
        if (err instanceof SecretBoxError && ids.length === 1) throw err;
      }
    }
    if (!key) throw new SecretBoxError("KMS could not decrypt the stored data key");
    try {
      return { value: gcmDecrypt(key, unb64(iv), unb64(tag), unb64(ct), purpose), migrated: !usedCurrent };
    } finally {
      key.fill(0);
    }
  }
  throw new SecretBoxError("Unrecognised sealed secret format");
}

/** Mask to the last 4 characters (never return the full value). */
export function maskSecret(value?: string): string {
  if (!value) return "****";
  return `****${value.slice(-4)}`;
}
