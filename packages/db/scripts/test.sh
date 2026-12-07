#!/usr/bin/env bash
# Applies every migration to a fresh database, then runs tests/*.sql.
# Needs a Postgres 16 superuser connection via the usual PG* env vars
# (the migrations create cluster roles; the tests SET ROLE core_app).
# Usage: scripts/test.sh            (database name defaults to platform_db_test)
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
db="${TEST_DATABASE:-platform_db_test}"
psql_opts=(-X -q -v ON_ERROR_STOP=1 --no-psqlrc)

psql "${psql_opts[@]}" -d postgres -c "DROP DATABASE IF EXISTS \"$db\" WITH (FORCE)"
psql "${psql_opts[@]}" -d postgres -c "CREATE DATABASE \"$db\""

for f in "$here"/migrations/*.sql; do
  echo "migrate $(basename "$f")"
  psql "${psql_opts[@]}" -d "$db" -1 -f "$f"
done

for f in "$here"/tests/*.sql; do
  echo "test    $(basename "$f")"
  psql "${psql_opts[@]}" -t -d "$db" -f "$f" >/dev/null
done

echo "all migrations and tests passed"
