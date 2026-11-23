/**
 * Minimal SQL migration runner: applies db/migrations/*.sql in name order,
 * once each, recorded in schema_migrations. Runs inside one transaction per file.
 */

import { readdir, readFile } from "fs/promises";
import path from "path";
import type { Queryable } from "./pg-store";

export function migrationsDir(): string {
  return process.env.SIGHTLINE_MIGRATIONS_DIR || path.join(/* turbopackIgnore: true */ process.cwd(), "db", "migrations");
}

export async function listMigrations(dir = migrationsDir()): Promise<{ name: string; sql: string }[]> {
  const names = (await readdir(/* turbopackIgnore: true */ dir)).filter((n) => /^\d+_[\w-]+\.sql$/.test(n)).sort();
  return Promise.all(names.map(async (name) => ({ name, sql: await readFile(path.join(/* turbopackIgnore: true */ dir, name), "utf8") })));
}

/** Session advisory lock key: instances starting together migrate one at a time. */
export const MIGRATION_LOCK = 7_274_201;

export async function runMigrations(db: Queryable, dir = migrationsDir()): Promise<string[]> {
  await db.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK]);
  try {
    return await migrateLocked(db, dir);
  } finally {
    await db.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK]).catch(() => undefined);
  }
}

async function migrateLocked(db: Queryable, dir: string): Promise<string[]> {
  await db.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())"
  );
  const done = new Set(
    (await db.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name)
  );
  const applied: string[] = [];
  for (const m of await listMigrations(dir)) {
    if (done.has(m.name)) continue;
    await db.query("BEGIN");
    try {
      await db.query(m.sql);
      await db.query("INSERT INTO schema_migrations (name) VALUES ($1)", [m.name]);
      await db.query("COMMIT");
      applied.push(m.name);
    } catch (err) {
      await db.query("ROLLBACK");
      throw err;
    }
  }
  return applied;
}
