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
 * "spf-prod-2026-12" is the production key. Its private half lives only in the
 * SIGHTLINE_PRICING_FEED_KEY GitHub Actions secret (and an offline copy), and
 * signs the feed in .github/workflows/pricing-feed.yml.
 *
 * "spf-dev-2026-12" is the development key used by tests and local work. It is
 * trusted only when NODE_ENV is not "production" (next build and the container
 * image set it), so a production build never accepts dev-signed prices.
 * To rotate: add the new kid, re-sign, release, then drop the old kid.
 */
const PROD_KEYS: Readonly<Record<string, string>> = {
  "spf-prod-2026-12": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAG1zeUc0Yfo6PwgO12ciyXnNHPITRK2bspYX7oSZQBU8=\n-----END PUBLIC KEY-----",
};

export const DEV_FEED_PUBLIC_KEYS: Readonly<Record<string, string>> = {
  "spf-dev-2026-12": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAw0v6CaBJrf8bDe9Kau8XDpyN5/jcwREf08HRSXCjuP4=\n-----END PUBLIC KEY-----",
};

export function feedPublicKeys(nodeEnv: string | undefined): Readonly<Record<string, string>> {
  return nodeEnv === "production" ? PROD_KEYS : { ...PROD_KEYS, ...DEV_FEED_PUBLIC_KEYS };
}

export const FEED_PUBLIC_KEYS: Readonly<Record<string, string>> = feedPublicKeys(process.env.NODE_ENV);
