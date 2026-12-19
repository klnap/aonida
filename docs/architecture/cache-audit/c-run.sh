#!/usr/bin/env bash
# Isolated fixture copy as in c-protocol.md
set -eu
: "${D:?}" "${B_VALKEY:?}" "${AONIDA_CACHE_REDIS_URL:?}" "${AONIDA_TEST_POSTGRES_ADMIN_URL:?}"
file=packages/aonida/postgres-test/cache-core.test.ts
sed -e '/^test(/,$d' -e "s/public: true, sort: true/public: true, filter: ['equals'], sort: true/" -e "/name: 'author',/s/public: true/public: true, filter: ['equals','exists']/" packages/aonida/postgres-test/content-cache.test.ts > "$D/mut/$file"
cat docs/architecture/cache-audit/c-core.txt >> "$D/mut/$file"
cd "$D/mut"
node_modules/.bin/vp test --config coverage.config.ts --maxWorkers=1 "$file"
