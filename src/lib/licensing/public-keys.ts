/**
 * Ed25519 public keys that sign Sightline licence keys, by key id (`kid`).
 * Public keys only: the private signing key is never committed.
 * Rotate by adding a new kid here, issuing with it, then removing the old kid
 * once its licences have expired. There is deliberately no env override: a
 * deployment cannot swap in its own key to self-issue licences.
 */
export const LICENCE_PUBLIC_KEYS: Readonly<Record<string, string>> = {
  "sl-2026-11": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAxM/zmjJ0VNqE3gYNM3hagw0SSQ0Vvj6HcAKAH09Qiao=\n-----END PUBLIC KEY-----",
};
