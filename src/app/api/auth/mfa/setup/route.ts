import { startEnrolment } from "@/lib/auth/mfa";
import { guarded } from "@/lib/platform/route-helpers";
import { localUserId } from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/auth/mfa/setup: new pending TOTP secret (shown once) for your authenticator app. */
export const POST = guarded(async (_request, principal) => startEnrolment(localUserId(principal)), "MFA setup");
