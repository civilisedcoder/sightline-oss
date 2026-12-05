/**
 * Verification of Sightline-signed documents: the price feed and Enterprise
 * release manifests. Both are compact JWS (Ed25519 / alg EdDSA), the same
 * construction as licence keys, signed with the feed key (feed-keys.ts).
 * Fails closed: an unsigned, malformed, wrongly typed or unknown-key document
 * is rejected and nothing from it is used.
 */
import { compactVerify, decodeProtectedHeader, importSPKI } from "jose";
import { FEED_PUBLIC_KEYS } from "./feed-keys";

export const FEED_TYP = "sightline-price-feed+jws";
export const MANIFEST_TYP = "sightline-release-manifest+jws";
const MAX_JWS = 1_000_000;

export class SignatureError extends Error {}

const cache = new Map<string, Promise<CryptoKey>>();
const key = (pem: string) => {
  let k = cache.get(pem);
  if (!k) {
    k = importSPKI(pem, "EdDSA");
    cache.set(pem, k);
  }
  return k;
};

/** Verify a compact JWS of type `typ`; returns the payload text and key id. */
export async function verifySigned(jws: string, typ: string, keys: Readonly<Record<string, string>> = FEED_PUBLIC_KEYS): Promise<{ payload: string; keyId: string }> {
  const token = jws.trim();
  if (!token || token.length > MAX_JWS || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new SignatureError("not a signed document");
  let kid: string;
  try {
    const h = decodeProtectedHeader(token);
    if (h.alg !== "EdDSA") throw new SignatureError("unsupported algorithm");
    if (h.typ !== typ) throw new SignatureError("wrong document type");
    if (typeof h.kid !== "string") throw new SignatureError("no key id");
    kid = h.kid;
  } catch (e) {
    throw e instanceof SignatureError ? e : new SignatureError("malformed signed document");
  }
  const pem = Object.prototype.hasOwnProperty.call(keys, kid) ? keys[kid] : undefined;
  if (!pem) throw new SignatureError(`unknown signing key ${kid.slice(0, 40)}`);
  try {
    const { payload } = await compactVerify(token, await key(pem), { algorithms: ["EdDSA"] });
    return { payload: new TextDecoder().decode(payload), keyId: kid };
  } catch {
    throw new SignatureError("bad signature");
  }
}
