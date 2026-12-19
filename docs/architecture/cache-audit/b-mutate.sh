#!/usr/bin/env bash
# After mutate.sh. Only edit the isolated copy. Review assertion output separately.
set -eu
: "${D:?}" "${AONIDA_TEST_POSTGRES_ADMIN_URL:?}" "${AONIDA_CACHE_REDIS_URL:?}"
root=$PWD
cd "$D/mut"
k=packages/modules/content/public/cache.ts
v=packages/aonida/src/database/postgres/content-cache.ts
m=packages/aonida/src/providers/cache/memory.ts
t=packages/aonida/postgres-test/content-cache.test.ts
u=packages/aonida/src/providers/cache/cache.test.ts
function restore_target() { cp "$root/$src" "$src"; cmp "$root/$src" "$src"; }
function check_target() {
  node_modules/.bin/vp test --config coverage.config.ts --maxWorkers=1 "$testfile" -t "$pattern" > "$D/$id.$1" 2>&1
}
for id in "${@}"; do
  src=$k
  testfile=$t
  case $id in
    auth) pattern='canonical plans'; testfile=$u; edit='s/!anonymous || //';;
    evidence) src=$v; pattern='cache provisioning'; edit="s/t.tgenabled IN ('O','A')/true/";;
    related) pattern='two instances'; edit='s/return .*ids.*sort().*/return [query.model.id]/';;
    atomic) src=$v; pattern='raw bulk statements'; edit='s/WHERE relation = TG_RELID/WHERE false AND relation = TG_RELID/';;
    generation) pattern='two instances'; edit='s/ids, before, plan/ids, plan/';;
    integrity) pattern='shared stores'; edit='s/timingSafeEqual(.*) {/true) {/';;
    lru) src=$m; testfile=$u; pattern='LRU isolates'; edit='s/entries.size >= capacity/entries.size > capacity/';;
    metrics) pattern='two instances'; edit='s/counters.hits++/counters.misses++/';;
    pending) testfile=packages/aonida/postgres-test/cache-preliminary.test.ts; pattern="B bounded provider"; edit="s/pending >= 8/pending >= 9/";;
    snapshot) src=packages/aonida/src/database/postgres/index.ts; testfile=packages/aonida/postgres-test/cache-preliminary.test.ts; pattern='B public snapshot'; edit="/version: versionReader/,/search: postgresSearch/s/repeatable read/read committed/";;
    *) exit 2;;
  esac
  cmp "$root/$src" "$src"
  trap restore_target EXIT
  check_target original
  sed -i "$edit" "$src"
  ! cmp -s "$root/$src" "$src" || exit 3
  if check_target mutant; then echo "$id survived"; exit 1; fi
  grep 'AssertionError' "$D/$id.mutant"
  restore_target
  check_target restored
  echo "$id restored"
done
