/**
 * Ed25519 public keys that sign the Sightline price feed (pricing/feed/*.jws)
 * and Sightline Enterprise release manifests, by key id (`kid`).
 *
 * Separate from the licence keys (src/lib/licensing/public-keys.ts): a feed
 * key can't issue licences and a licence key can't sign prices. Public keys
 * only; the private key is never committed (see docs/pricing-data.md, "Feed
 * signing key"). There is deliberately no env override, so a deployment can't
 * be pointed at prices signed by someone else.
 *
 * "spf-dev-2026-12" is the development key generated for the first feed. It
 * must be replaced by a production key held offline (KMS / HSM) before GA:
 * add the new kid here, re-sign the feed with it, then drop the dev kid.
 */
export const FEED_PUBLIC_KEYS: Readonly<Record<string, string>> = {
  "spf-dev-2026-12": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAw0v6CaBJrf8bDe9Kau8XDpyN5/jcwREf08HRSXCjuP4=\n-----END PUBLIC KEY-----",
};
