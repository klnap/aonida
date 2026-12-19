#!/usr/bin/env bash
# Run from the built workspace root with a disposable admin URL.
set -eu
: "${D:?private evidence directory}" "${AONIDA_TEST_POSTGRES_ADMIN_URL:?disposable PostgreSQL required}"
mkdir "$D/mut"
git ls-files -z | rsync -a --from0 --files-from=- . "$D/mut"
for p in node_modules packages/{aonida,modules,sdk,cli,mcp}/{node_modules,dist}; do
  if test -d "$p"; then ln -s "$PWD/$p" "$D/mut/$p"; fi
done
root=$PWD
cd "$D/mut"
src=packages/modules/content/public/cache.ts
sql=packages/aonida/src/database/postgres/content-cache.ts
function restore_cache_sources() {
  cp "$root/$src" "$src"
  cp "$root/$sql" "$sql"
  cmp "$root/$src" "$src" && cmp "$root/$sql" "$sql"
}
trap restore_cache_sources EXIT
function check_cache_contract() {
  node_modules/.bin/vp test --config coverage.config.ts --maxWorkers=1 packages/aonida/postgres-test/content-cache.test.ts -t "$pattern" > "$D/$1" 2>&1
}
for id in fill flight bump; do
  case "$id" in
    fill) pattern='commit between reading';;
    flight) pattern='post-commit readers';;
    bump) pattern='raw bulk statements';;
  esac
  check_cache_contract "$id.original"
  case "$id" in
    fill) sed -i 's/await version(database, ids, deadline) === before/await version(database, ids, deadline) !== undefined/' "$src";;
    flight) sed -i 's/const flight = flights.get(key)/const groupKey = cursorContext([ids, plan])\n      const flight = flights.get(groupKey)/;s/flights.set(key,/flights.set(groupKey,/;s/flights.delete(key)/flights.delete(groupKey)/' "$src";;
    bump) sed -i 's/WHERE aonida_cache.versions.writer IS DISTINCT FROM EXCLUDED.writer;/;/' "$sql";;
  esac
  if check_cache_contract "$id.mutant"; then echo "$id survived"; exit 1; fi
  grep -q 'AssertionError' "$D/$id.mutant"
  restore_cache_sources
  check_cache_contract "$id.restored"
  echo "$id restored"
done
