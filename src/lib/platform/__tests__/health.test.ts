import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { GET } from "@/app/api/health/route";
import { classifyPath } from "@/lib/auth/route-access";
import { requiredRole } from "@/lib/auth/rbac";
import pkg from "../../../../package.json";

describe("GET /api/health", () => {
  it("is public, uncached and data-free", async () => {
    assert.equal(classifyPath("/api/health"), "public");
    assert.equal(requiredRole("/api/health", "GET"), "public");
    const res = await GET();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), { status: "ok", version: pkg.version });
  });

  it("only GET is exported, so other methods get 405 from Next", async () => {
    const mod = await import("@/app/api/health/route");
    assert.deepEqual(Object.keys(mod).filter((k) => /^[A-Z]+$/.test(k)), ["GET"]);
  });
});
