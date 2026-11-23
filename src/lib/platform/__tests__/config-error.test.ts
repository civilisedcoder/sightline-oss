import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { guarded } from "@/lib/platform/route-helpers";
import { ConfigError } from "@/lib/platform/config-error";

describe("config errors map to 400 in production builds (QA)", () => {
  it("guarded() maps by marker, not class name (minifiers rename classes)", async () => {
    class X extends ConfigError {}
    Object.defineProperty(X, "name", { value: "t" });
    const h = guarded(async () => {
      throw new X("Name is required");
    }, "Thing");
    const prev = process.env.SIGHTLINE_API_SECRET;
    process.env.SIGHTLINE_API_SECRET = "s".repeat(32);
    const res = await h(new Request("http://x/api/dashboards", { method: "POST", headers: { authorization: `Bearer ${"s".repeat(32)}` } }));
    if (prev === undefined) delete process.env.SIGHTLINE_API_SECRET; else process.env.SIGHTLINE_API_SECRET = prev;
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: "Name is required" });
  });
  it("every *ConfigError class carries the marker", () => {
    const bad: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const f = path.join(d, n);
        if (statSync(f).isDirectory()) { if (n !== "__tests__") walk(f); continue; }
        if (!f.endsWith(".ts")) continue;
        const s = readFileSync(f, "utf8");
        for (const m of s.matchAll(/class (\w+ConfigError) extends (\w+) \{([^}]*)\}/g)) if (m[2] !== "ConfigError" && !m[3]!.includes("configError = true")) bad.push(`${f}: ${m[1]}`);
      }
    };
    walk(path.resolve(__dirname, "../.."));
    assert.deepEqual(bad, []);
  });
});
