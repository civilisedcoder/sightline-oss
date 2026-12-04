/** Where `/` sends a visitor: the dashboard when signed in, first-run setup when no admin exists, else login. */
export function rootDestination(input: { signedIn: boolean; needsSetup: boolean }): "/app" | "/setup/admin" | "/login" {
  if (input.signedIn) return "/app";
  return input.needsSetup ? "/setup/admin" : "/login";
}
