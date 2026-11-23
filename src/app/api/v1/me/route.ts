import { apiKeyHandler } from "@/lib/public-api/handler";
import { publicKey } from "@/lib/public-api/keys";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/me: the calling key's name, scopes and expiry. */
export const GET = apiKeyHandler(null, async (_r, key) => {
  const { id, name, prefix, scopes, expiresAt } = publicKey(key);
  return { key: { id, name, prefix, scopes, expiresAt } };
}, "me");
