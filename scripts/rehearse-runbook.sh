#!/usr/bin/env bash
# Runbook rehearsal on a real Postgres: migrate from empty, back up, restore,
# rotate SIGHTLINE_ENCRYPTION_KEY with dual-key reads. Needs psql, pg_dump and
# pg_restore on PATH and PGURL pointing at a server (the database is created).
set -euo pipefail
: "${PGURL:?set PGURL, e.g. postgres://postgres@127.0.0.1:55432}"
DB=sl_rehearse; RESTORED=sl_rehearse_restored
run() { DATABASE_URL="$PGURL/$1" SIGHTLINE_PLATFORM_STORE= SIGHTLINE_TENANT_ID=rehearsal npx tsx scripts/rehearse-step.ts "$2"; }
KEY_A=$(openssl rand -base64 32); KEY_B=$(openssl rand -base64 32)
for d in $DB $RESTORED; do psql "$PGURL/postgres" -qc "DROP DATABASE IF EXISTS $d" -c "CREATE DATABASE $d"; done
echo "== 1. fresh install: migrations from empty, seed with key A"
SIGHTLINE_ENCRYPTION_KEY=$KEY_A run $DB seed
psql "$PGURL/$DB" -Atc "SELECT 'migrations applied: ' || count(*) FROM schema_migrations"
echo "== 2. backup (pg_dump -Fc) and restore into a new database"
pg_dump -Fc "$PGURL/$DB" -f /tmp/sl_rehearse.dump
pg_restore --no-owner -d "$PGURL/$RESTORED" /tmp/sl_rehearse.dump
SIGHTLINE_ENCRYPTION_KEY=$KEY_A run $RESTORED verify
echo "== 3. upgrade/restart on the restored copy: migrations are idempotent"
SIGHTLINE_ENCRYPTION_KEY=$KEY_A run $RESTORED verify
echo "== 4. rotate: key B current, key A previous; old values read, then re-save"
SIGHTLINE_ENCRYPTION_KEY=$KEY_B run $RESTORED expect-fail
SIGHTLINE_ENCRYPTION_KEY=$KEY_B SIGHTLINE_ENCRYPTION_KEY_PREVIOUS=$KEY_A run $RESTORED resave
echo "== 5. remove the previous key: re-saved values read with key B alone"
SIGHTLINE_ENCRYPTION_KEY=$KEY_B run $RESTORED verify
echo "REHEARSAL OK"
