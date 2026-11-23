import type { Principal } from "@/lib/auth";
import { HttpError } from "@/lib/platform/route-helpers";

/** MFA is for local accounts; SSO users use their identity provider's MFA. */
export function localUserId(p: Principal): string {
  if (p.via !== "password" || !p.sub.startsWith("user:")) throw new HttpError(400, "MFA here is for local accounts. SSO users set up MFA at their identity provider.");
  return p.sub.slice(5);
}
