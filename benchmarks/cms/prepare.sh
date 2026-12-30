#!/usr/bin/env bash
# Start with a new private directory and a built disposable source copy.
set -euo pipefail
: "${ROOT:?}" "${WORKSPACE:?}"
umask 077
test "$(psql -XAtc 'show cluster_name')" = "${BENCH_CLUSTER:?}"
printf 'export AONIDA_AUTH_SECRET=%s BENCH_PASSWORD=%s PAYLOAD_TELEMETRY_DISABLED=true\n' "$(openssl rand -hex 36)" "$(openssl rand -hex 22)" >"$ROOT/env"
source "$ROOT/env"
(cd "$WORKSPACE/packages/aonida"; bun pm pack --filename "$ROOT/aonida.tgz" > "$ROOT/pack")
cp benchmarks/cms/app/{host,native}.mjs "$WORKSPACE/"
for v in app stable beta;do
  createdb "stage12_$v"
  mkdir "$ROOT/$v"
  cp "benchmarks/cms/$v/"{package.json,bun.lock} benchmarks/cms/{runner,payload,work,writes,extra,profile,arrivals}.mjs "$ROOT/$v/"
  if [[ "$v" == app ]];then
    cp benchmarks/cms/app/app.config.ts "$ROOT/app/"
    cp -r "$WORKSPACE/packages/create-aonida/starter/migrations" "$ROOT/app/"
  fi
  (
    cd "$ROOT/$v"
    bun install --ignore-scripts --frozen-lockfile
    if [[ "$v" == app ]];then
      bun node_modules/.bin/aonida migrate
      bun node_modules/.bin/aonida migration:create probe
      bun node_modules/.bin/aonida migrate
    fi
    NODE_ENV=development node runner.mjs seed
    psql -v ON_ERROR_STOP=1 "stage12_$v" -c 'create extension pg_stat_statements'
    NODE_ENV=production node runner.mjs graph
  )
done
