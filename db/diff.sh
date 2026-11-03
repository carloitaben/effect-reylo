#!/usr/bin/env bash
# db/schema.sql is the desired state.
#   db/diff.sh diff <name>   write a dbmate migration (up + down) from the schema.sql diff
#   db/diff.sh check         exit 1 if schema.sql is ahead of the migrations (CI)
# Needs dbmate and sqlite3def on PATH.
set -euo pipefail

SCHEMA=db/schema.sql
MIGRATIONS=db/migrations

command -v sqlite3def >/dev/null || { echo "sqlite3def not on PATH: https://github.com/sqldef/sqldef/releases" >&2; exit 1; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
db=$tmp/migrated.db

# dbmate's bookkeeping table is not part of the schema
printf 'skip_tables: |\n  schema_migrations\n' > "$tmp/sqldef.yml"
def() { sqlite3def "$db" --config "$tmp/sqldef.yml" --enable-drop "$@"; }
# dry-run output without `-- comments` and the transaction wrapper
statements() { grep -v -e '^--' -e '^BEGIN;$' -e '^COMMIT;$' || true; }

# scratch db at the current migration state
DATABASE_URL=sqlite:$db DBMATE_MIGRATIONS_DIR=$MIGRATIONS dbmate --no-dump-schema up >/dev/null

up=$(def --dry-run --file "$SCHEMA" | statements)

case "${1:-}" in
  check)
    [ -z "$up" ] || { echo "schema.sql is ahead of migrations:" >&2; echo "$up" >&2; exit 1; }
    echo ok ;;
  diff)
    name=${2:?usage: db/diff.sh diff <name>}
    [ -n "$up" ] || { echo "schema.sql matches migrations, nothing to do"; exit 0; }
    # down: from the new schema back to the old one
    def --export > "$tmp/old.sql"
    def --file "$SCHEMA" >/dev/null
    down=$(def --dry-run --file "$tmp/old.sql" | statements)
    file=$MIGRATIONS/$(date -u +%Y%m%d%H%M%S)_$name.sql
    printf -- '-- migrate:up\n%s\n\n-- migrate:down\n%s\n' "$up" "$down" > "$file"
    echo "wrote $file" ;;
  *) echo "usage: db/diff.sh diff <name> | check" >&2; exit 2 ;;
esac
