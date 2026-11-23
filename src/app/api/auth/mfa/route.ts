import { mfaRequired } from "@/lib/auth/mfa";
import { getUser } from "@/lib/auth/users";
import { guarded } from "@/lib/platform/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/auth/mfa: your MFA status (no secrets). */
export const GET = guarded(async (_request, principal) => {
  if (principal.via !== "password") return { applicable: false, required: false, enabled: false };
  const u = await getUser(principal.sub.slice(5));
  return { applicable: true, required: mfaRequired(), enabled: !!u?.mfa, recoveryCodesLeft: u?.mfa?.recovery.length ?? 0, since: u?.mfa?.enabledAt ?? null };
}, "MFA status");
