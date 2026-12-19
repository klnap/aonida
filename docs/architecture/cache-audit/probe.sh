#!/usr/bin/env bash
# Run after mutate.sh, only in its restored disposable source copy.
set -eu
: "${D:?private evidence directory}" "${AONIDA_TEST_POSTGRES_ADMIN_URL:?loopback disposable cluster}"
base=packages/aonida/postgres-test/content-cache.test.ts
probe=packages/aonida/postgres-test/cache-preliminary.test.ts
cmp packages/modules/content/public/cache.ts "$D/mut/packages/modules/content/public/cache.ts"
cmp packages/aonida/src/database/postgres/content-cache.ts "$D/mut/packages/aonida/src/database/postgres/content-cache.ts"
sed -e '/^test(/,$d' -e "/id: 'authors', localization/{h;p;x;s/id: 'authors'/id: 'writers'/;}" "$base" > "$D/mut/$probe"
cat "docs/architecture/cache-audit/${1:-probe}.txt" >> "$D/mut/$probe"
cd "$D/mut"
node_modules/.bin/vp test --config coverage.config.ts --maxWorkers=1 "$probe"
