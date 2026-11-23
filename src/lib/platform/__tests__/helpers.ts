/** Shared test setup: env secrets, memory stores, signed sessions per role. */
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { FilePlatformStore, setPlatformStoreForTests } from "@/lib/platform/store";
import { FileScanStore, setScanStoreForTests } from "@/lib/store";
import type { Role } from "@/lib/auth/rbac";

export const API_SECRET = "test-api-secret-0123456789abcdef";
process.env.SIGHTLINE_API_SECRET = API_SECRET;
process.env.SIGHTLINE_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.SIGHTLINE_PLATFORM_STORE = "memory";

export function freshStores() {
  const platform = new FilePlatformStore(null);
  const scan = new FileScanStore(null);
  setPlatformStoreForTests(platform);
  setScanStoreForTests(scan);
  return { platform, scan };
}

export async function cookieFor(role: Role | "legacy"): Promise<string> {
  const { token } = await createSessionToken({
    secret: API_SECRET,
    identity: role === "legacy" ? undefined : { sub: `oidc:idp.example.com:${role}`, email: `${role}@example.com`, role, idp: "oidc" },
  });
  return `${SESSION_COOKIE}=${token}`;
}

export function req(path: string, init: { method?: string; cookie?: string; bearer?: string; body?: unknown; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.cookie) headers.cookie = init.cookie;
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  return new Request(`http://localhost${path}`, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}
