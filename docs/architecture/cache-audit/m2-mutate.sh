#!/usr/bin/env bash
# Usage: point D at a fresh copy prepared per c-protocol.md.
set -eu
: "${D:?}" "${AONIDA_TEST_POSTGRES_ADMIN_URL:?}"
root=$PWD
cd "$D/mut"
test "$PWD" != "$root"
snapshot=packages/aonida/src/database/postgres/snapshot.ts
entry=packages/aonida/src/database/postgres/index.ts
unit=packages/aonida/src/database/postgres/snapshot.test.mjs
local=packages/aonida/postgres-test/computed-access.test.mjs
function suite() {
  node_modules/.bin/vp test --config coverage.config.ts --maxWorkers=1 "$unit" "$local" "$content" "$delivery" >"$D/$1.log" 2>&1
}
content=packages/aonida/postgres-test/content-cache.test.ts
delivery=packages/modules/content/public/delivery.test.mjs
suite original
function verify_mutation() {
  local name=$1 source=$2 patch=$3 testfile=$4
  cmp "$root/$source" "$source"
  sed -i "$patch" "$source"
  if cmp -s "$root/$source" "$source"; then echo "Missing patch: $name"; exit 1; fi
  diff -u "$root/$source" "$source" >"$D/$name.patch" || test $? = 1
  local code=0
  local pattern=.
  if [ "$testfile" = "$content" ]; then pattern='snapshot batches|ID batches'; fi
  node_modules/.bin/vp test --config coverage.config.ts --maxWorkers=1 "$testfile" -t "$pattern" >"$D/$name.log" 2>&1 || code=$?
  cp "$root/$source" "$source"
  cmp "$root/$source" "$source"
  if [ "$code" = 0 ]; then echo "Survived: $name"; return 1; fi
  echo "Inspect $name semantic failure"
}
verify_mutation M-scope "$entry" 's/return readSnapshot(makeOperations(executor, models, operation => operation(executor)), read)/return read(makeOperations(executor, models, operation => operation(executor)))/' "$local"
verify_mutation M-locale "$snapshot" 's/input.id, input.locale, input.stage/input.id, input.stage/' "$unit"
verify_mutation M-stage "$snapshot" 's/input.id, input.stage/input.id/' "$unit"
verify_mutation M-copy "$snapshot" 's/structuredClone(await result)/await result/' "$unit"
verify_mutation M-failure "$snapshot" 's/if (reads.delete(key)) entries--/entries--/' "$unit"
verify_mutation M-bound "$snapshot" 's/const maxEntries = 100/const maxEntries = 101/' "$unit"
verify_mutation M-bytes "$snapshot" 's/bytes + size <= maxBytes/true/' "$unit"
dispatch=packages/modules/content/public/index.ts
content=packages/aonida/postgres-test/content-cache.test.ts
delivery=packages/modules/content/public/delivery.test.mjs
verify_mutation M-projection "$dispatch" 's/cursorContext(\[shape, after\])/cursorContext([{ ...shape, projection: undefined }, after])/' "$content"
verify_mutation M-view "$dispatch" 's/cursorContext(\[shape, after\])/cursorContext([{ ...shape, locale: undefined }, after])/' "$content"
verify_mutation M-association "$dispatch" 's/values.get(id)/values.values().next().value/' "$content"
verify_mutation M-policy "$dispatch" 's/!plan.composite || !readDependencies(query, schema)/!plan.composite/' "$delivery"
verify_mutation M-batch "$dispatch" 's/group.ids.size > 1/group.ids.size > 12/' "$delivery"
suite restored
