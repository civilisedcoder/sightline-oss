import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, verifySessionToken } from "@/lib/auth/session";
import { firstRunStatus, sessionUser } from "@/lib/auth/users";
import { rootDestination } from "@/lib/auth/root-destination";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * `/` is the front door of the product, not a website:
 *  - signed in → the dashboard (/app)
 *  - no admin account yet → first-run "Set your admin password" (/setup/admin)
 *  - otherwise → /login
 */
export default async function RootPage() {
  const session = await verifySessionToken((await cookies()).get(SESSION_COOKIE)?.value);
  let signedIn = false;
  if (session.ok) {
    const p = session.payload;
    signedIn = !(p.idp === "password" && !(p.sub && (await sessionUser(p.sub, p.ver))));
  }
  const { needsSetup } = signedIn ? { needsSetup: false } : await firstRunStatus();
  redirect(rootDestination({ signedIn, needsSetup }));
}
