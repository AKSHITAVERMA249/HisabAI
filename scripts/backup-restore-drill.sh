#!/usr/bin/env bash
set -euo pipefail

# HisabAI Postgres Backup & Restore Verification Drill (SPEC 10)
# Usage:
#   ./scripts/backup-restore-drill.sh
#
# Performs:
#  1. Logical backup (pg_dump) of public/auth schema + data into a temp dump file
#  2. Creates scratch DB `hisabai_restore_drill`
#  3. Restores dump into `hisabai_restore_drill`
#  4. Verifies exact table row-count parity across core khata/dairy/subscription tables
#  5. Drops scratch DB and removes temporary artifact

DRILL_DB="hisabai_restore_drill"
DUMP_FILE="$(mktemp /tmp/hisabai_backup_XXXXXX.sql)"
trap 'rm -f "$DUMP_FILE"' EXIT

if command -v docker >/dev/null 2>&1; then
  PG_CONTAINER="$(docker ps --format '{{.Names}}' | grep -E 'supabase_db_' | head -n 1 || true)"
else
  PG_CONTAINER=""
fi

if [[ -n "$PG_CONTAINER" ]]; then
  echo "Using local Supabase Postgres container: $PG_CONTAINER"
  run_psql() {
    docker exec -i "$PG_CONTAINER" psql -U postgres "$@"
  }
  run_pg_dump() {
    docker exec "$PG_CONTAINER" pg_dump -U postgres --schema=public postgres
  }
else
  DB_URL="${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
  echo "Using DATABASE_URL host connection"
  run_psql() {
    psql "$DB_URL" "$@"
  }
  run_pg_dump() {
    pg_dump "$DB_URL" --schema=public
  }
fi

echo "Step 1/4: Creating logical backup -> $DUMP_FILE"
run_pg_dump > "$DUMP_FILE"

echo "Step 2/4: Creating scratch database $DRILL_DB"
run_psql -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS $DRILL_DB;" >/dev/null
run_psql -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE $DRILL_DB;" >/dev/null

cleanup_db() {
  run_psql -d postgres -c "DROP DATABASE IF EXISTS $DRILL_DB;" >/dev/null 2>&1 || true
}
trap 'cleanup_db; rm -f "$DUMP_FILE"' EXIT

echo "Step 3/4: Restoring backup into $DRILL_DB"
# Bootstrap minimal auth stub if restoring public schema alone into clean scratch DB
run_psql -d "$DRILL_DB" -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY);
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid; $$;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb; $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
SQL

sed '/^ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin/d' "$DUMP_FILE" | run_psql -d "$DRILL_DB" -v ON_ERROR_STOP=1 >/dev/null

echo "Step 4/4: Verifying row-count parity between source (postgres) and restored ($DRILL_DB)"
COUNT_SQL="SELECT 'businesses:' || COUNT(*) || ',customers:' || (SELECT COUNT(*) FROM public.customers) || ',transactions:' || (SELECT COUNT(*) FROM public.transactions) || ',ledger_entries:' || (SELECT COUNT(*) FROM public.ledger_entries) || ',milk_records:' || (SELECT COUNT(*) FROM public.milk_records) || ',subscriptions:' || (SELECT COUNT(*) FROM public.subscriptions) FROM public.businesses;"

SRC_COUNTS="$(run_psql -d postgres -t -A -c "$COUNT_SQL")"
DST_COUNTS="$(run_psql -d "$DRILL_DB" -t -A -c "$COUNT_SQL")"

echo "Source counts:   $SRC_COUNTS"
echo "Restored counts: $DST_COUNTS"

if [[ "$SRC_COUNTS" != "$DST_COUNTS" ]]; then
  echo "ERROR: Row-count parity mismatch after restore!" >&2
  exit 1
fi

echo "SUCCESS: Backup & restore drill verified with 100% row-count parity."
