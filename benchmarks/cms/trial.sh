#!/usr/bin/env bash
set -euo pipefail
export PGHOST=127.0.0.1 PGPORT=55443 PGDATABASE=postgres NODE_ENV=production
: "${ROOT:?}" "${WORKSPACE:?}" "${DATABASE_URL:?}"
test "$(psql -Atc 'show data_directory')" = "$ROOT/data"
case "$1" in app|stable|beta) ;; *) exit 2;; esac
case "$2" in writes|native|extra|extended) ;; *) exit 2;; esac
cd "$ROOT/$1"
db="stage12_${1}_trial"
createdb -T "stage12_$1" "$db"
trap 'dropdb "$db"' EXIT
if [[ "$1" == app && "$2" == extra ]];then psql -v ON_ERROR_STOP=1 "$db" -c "create extension if not exists pg_trgm; create extension if not exists unaccent";fi
node runner.mjs "$2" "${3:-100000}" "${4:-1}"
