#!/usr/bin/env bash
set -euo pipefail
: "${ROOT:?}" "${WORKSPACE:?}"
echo 'participant,trial,seconds,maxrss_KiB,dependency_bytes' > "$ROOT/install.csv"
participants=(app stable beta)
for r in 1 2 3;do
  for i in 0 1 2;do
    v=${participants[$(((r+i-1)%3))]}
    dest=$ROOT/install-$v-$r
    mkdir "$dest"
    cp "$ROOT/$v/"{package.json,bun.lock} "$dest/"
    (
      cd "$dest"
      /usr/bin/time -f '%e,%M' -o timing bun install --ignore-scripts --frozen-lockfile >install.log 2>&1
      echo "$v,$r,$(cat timing),$(du -sb node_modules |cut -f1)" >> "$ROOT/install.csv"
    )
  done
done
{
  stat -c 'framework archive %s' "$ROOT/aonida.tgz"
  for v in stable beta;do
    du -sb "$ROOT/$v/node_modules/payload" |awk -v v="$v" '{print v,"core",$1}'
  done
  cd "$WORKSPACE"
  for tree in packages/sdk/dist apps/playground/.aonida/build/dashboard;do
    find "$tree" -name '*.js' -printf '%s\n'|awk -v v="$tree" '{n+=$1} END{print v,NR,"js files",n}'
  done
  gzip -cn packages/sdk/dist/index.js |wc -c
} >"$ROOT/distribution"
