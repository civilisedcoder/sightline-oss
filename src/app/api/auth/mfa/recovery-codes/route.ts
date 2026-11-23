import { regenerateRecoveryCodes, verifyMfa } from "@/lib/auth/mfa";
import { audit } from "@/lib/platform/audit";
import { actorOf, guarded, HttpError, jsonBody } from "@/lib/platform/route-helpers";
import { localUserId } from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/auth/mfa/recovery-codes { code }: replace all recovery codes (old ones stop working). */
export const POST = guarded(async (request, principal) => {
  const id = localUserId(principal);
  const body = (await jsonBody(request)) as { code?: unknown };
  const r = await verifyMfa(id, { code: body.code });
  if (!r.ok) throw new HttpError(r.reason === "locked" ? 429 : 400, r.reason === "locked" ? "Too many failed attempts. Try again in 15 minutes." : "Invalid code");
  const out = await regenerateRecoveryCodes(id);
  await audit({ action: "user.mfa", actor: actorOf(principal), target: r.user.email, details: { recoveryCodesRegenerated: true } });
  return out;
}, "MFA recovery codes");
