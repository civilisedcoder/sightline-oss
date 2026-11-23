/**
 * Real Postgres (opt-in: SIGHTLINE_TEST_PG_URL=postgres://… on a scratch
 * database). Several app instances (separate pools) start at once against an
 * empty database, migrate, and share the API rate limit and the audit chain.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPlatformStore } from "@/lib/platform/store";
import { rateLimited } from "@/lib/public-api/keys";

const url = process.env.SIGHTLINE_TEST_PG_URL;

describe("real Postgres", { skip: !url && "set SIGHTLINE_TEST_PG_URL to a scratch database" }, () => {
  const instances = () => Array.from({ length: 4 }, () => createPlatformStore({ DATABASE_URL: url, SIGHTLINE_TENANT_ID: "pg-real" } as unknown as NodeJS.ProcessEnv));

  it("concurrent first start migrates once; the rate limit is shared and exact across instances", async () => {
    const pg = await import("pg");
    const admin = new pg.default.Pool({ connectionString: url, max: 1 });
    await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
    const stores = instances();
    const now = new Date("2026-10-30T10:00:30Z");
    const key = `k-${Date.now()}`;
    const results = await Promise.all(Array.from({ length: 200 }, (_, i) => rateLimited(key, 120, stores[i % stores.length]!, now)));
    assert.equal(results.filter((x) => !x).length, 120, "exactly 120 allowed across 4 instances");
    assert.equal(results.filter((x) => x).length, 80);
    const m = await admin.query("SELECT name FROM schema_migrations ORDER BY name");
    assert.deepEqual(m.rows.map((r: { name: string }) => r.name), ["001_init.sql", "002_setup_state.sql", "003_platform.sql", "004_iac.sql", "005_rate_limits.sql"]);
    const c = await admin.query("SELECT count FROM rate_limits WHERE tenant_id = 'pg-real' AND key = $1", [`apikey:${key}`]);
    assert.equal(c.rows[0].count, 200);
    assert.equal(await rateLimited(key, 120, stores[0]!, new Date("2026-10-30T10:01:00Z")), false, "a new window starts at zero");
    await admin.end();
  });
});
