#!/usr/bin/env bash
# Paired controls. Use the private source copy from c-protocol.md.
set -eu
: "${D:?}" "${B_VALKEY:?}" "${AONIDA_CACHE_REDIS_URL:?}" "${AONIDA_TEST_POSTGRES_ADMIN_URL:?}"
a=docs/architecture/cache-audit
p=packages/aonida/postgres-test
file="$p/m2.test.ts"
# Keep the C database setup, proxy, acquisition configuration and real providers.
sed '/^test(/,$d' "$D/mut/$p/content-cache.test.ts" >"$D/mut/$file"
sed -n '1,4p;7,19p;45,64p' "$a/c-paths.txt" | sed "s@paths.jsonl@m2.jsonl@;s/for(const target of .*for(const delay/for(const target of ['db'])for(const delay/" >>"$D/mut/$file"
cat "$a/m2.txt" >>"$D/mut/$file"
git show "6388894af049f1bb9c281d7ba76cf25e2472f9dc:$p/computed-access.test.mjs" >"$D/computed-source"
cd "$D/mut"
node_modules/.bin/vp test --config coverage.config.ts --maxWorkers=1 "$file"
file="$p/m2-computed.test.mjs"
{
  echo "import {Client} from 'pg';import {vi} from 'vite-plus/test';import {appendFileSync} from 'node:fs'"
  sed -e "/const grants =/e cat \"$OLDPWD/$a/m2-computed.txt\"" -e 's/30000/90000/' "$D/computed-source"
} >"$file"
node_modules/.bin/vp test --config coverage.config.ts --maxWorkers=1 "$file"
