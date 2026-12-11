#!/usr/bin/env bash
# Publish a curated copy of the local dev database to a hosted Postgres (ADR-045).
#
#   TARGET_DATABASE_URL='postgresql://...?sslmode=require' npm run db:publish
#
# Run it in your own terminal: the target URL contains your database password and is never
# written to disk or echoed. Uses the local Supabase container's pg_dump/psql, so Docker and
# `npm run db:start` must be running. The target must be empty (no RailIQ tables yet).
#
# What is published: everything in the public schema EXCEPT lab experiments (only the
# pre-registered reference experiments), API keys and the audit log.
set -euo pipefail

CONTAINER="${RAILIQ_DB_CONTAINER:-supabase_db_railiq}"
SCRATCH_DB="railiq_publish"
DUMP="$(mktemp -t railiq-publish.XXXXXX).sql"
trap 'rm -f "$DUMP"' EXIT

: "${TARGET_DATABASE_URL:?Set TARGET_DATABASE_URL to the hosted database URL (with sslmode=require)}"
case "$TARGET_DATABASE_URL" in
  postgres://* | postgresql://*) ;;
  *) echo "Refusing: TARGET_DATABASE_URL is not a postgres:// connection string (paste the Supabase session pooler URL)." >&2; exit 1 ;;
esac
case "$TARGET_DATABASE_URL" in
  *@localhost[:/]* | *@127.0.0.1[:/]*) ;;
  *sslmode=require* | *sslmode=verify-ca* | *sslmode=verify-full*) ;;
  *) echo "Refusing: a hosted TARGET_DATABASE_URL must include sslmode=require." >&2; exit 1 ;;
esac

# Local scratch work runs as the container's superuser (needed to bypass guard triggers while curating).
local_psql() { docker exec -i "$CONTAINER" psql -U supabase_admin -v ON_ERROR_STOP=1 -q "$@"; }
target_psql() { docker exec -i -e PGURL="$TARGET_DATABASE_URL" "$CONTAINER" sh -c 'psql "$PGURL" -v ON_ERROR_STOP=1 -q "$@"' -- "$@"; }

echo "1/5 Checking the target is reachable and empty"
existing="$(target_psql -tAc "select count(*) from information_schema.tables where table_schema = 'public' and table_name = 'payments'")"
if [ "$existing" != "0" ]; then
  echo "Refusing: the target already has RailIQ tables. Use an empty database." >&2
  exit 1
fi

echo "2/5 Building a curated copy of the local database"
local_psql -d postgres -c "drop database if exists $SCRATCH_DB" -c "create database $SCRATCH_DB"
for f in supabase/migrations/*.sql; do
  local_psql -d "$SCRATCH_DB" < "$f"
done
docker exec "$CONTAINER" sh -c "pg_dump -U supabase_admin -d postgres --schema=public --data-only -Fc | pg_restore -U supabase_admin -d $SCRATCH_DB --data-only --disable-triggers --no-owner --no-privileges"
local_psql -d "$SCRATCH_DB" <<'SQL'
set session_replication_role = replica;
delete from experiment_arms where experiment_id in (select experiment_id from experiments where kind <> 'reference');
delete from experiments where kind <> 'reference';
delete from api_keys;
delete from audit_logs;
SQL

echo "3/5 Exporting data"
docker exec "$CONTAINER" pg_dump -U supabase_admin -d "$SCRATCH_DB" --schema=public --data-only --no-owner --no-privileges \
  | grep -v -e '^SET transaction_timeout' -e "set_config('search_path', '', false)" > "$DUMP"
local_psql -d postgres -c "drop database $SCRATCH_DB"

echo "4/5 Applying migrations to the target"
for f in supabase/migrations/*.sql; do
  target_psql < "$f"
done

echo "5/5 Loading data (one transaction)"
target_psql -1 < "$DUMP"

echo "Published. Row counts on the target:"
target_psql -tAc "select 'payments', count(*) from payments union all select 'experiments', count(*) from experiments union all select 'credentials', count(*) from credentials union all select 'app_users', count(*) from app_users"
