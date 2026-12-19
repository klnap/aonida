#!/usr/bin/env bash
# M-C07-R1. Use a fresh private D and a disposable loopback PostgreSQL URL.
set -eu
: "${D:?private evidence directory}" "${AONIDA_TEST_POSTGRES_ADMIN_URL:?disposable PostgreSQL required}"
root=$PWD
mkdir "$D/r1"
git ls-files -z | rsync -a --from0 --files-from=- . "$D/r1"
for p in node_modules packages/{aonida,modules,sdk,cli,mcp}/{node_modules,dist}; do
  if test -d "$p"; then ln -s "$root/$p" "$D/r1/$p"; fi
done
cd "$D/r1"
src=packages/aonida/src/database/postgres/index.ts
function restore_snapshot_source() {
  cp "$root/$src" "$src"
  cmp "$root/$src" "$src"
}
trap restore_snapshot_source EXIT
function check_snapshot() {
  node_modules/.bin/vp test --config coverage.config.ts --maxWorkers=1 packages/aonida/postgres-test/document-snapshot.test.mjs > "$D/$1" 2>&1
}
check_snapshot repaired
sed -i "/async readDocumentSnapshot(read)/,/^    },/s/isolationLevel: 'repeatable read'/isolationLevel: 'read committed'/" "$src"
if check_snapshot mutant; then echo 'C07 mutant survived'; exit 1; fi
grep -Fq 'AssertionError: expected [ 1, 2 ] to deeply equal [ 1, 1 ]' "$D/mutant"
restore_snapshot_source
check_snapshot restored
