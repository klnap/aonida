#!/usr/bin/env bash
set -eu
export NODE_ENV=production
: "${ROOT:?}" "${WORKSPACE:?}" "${DATABASE_URL:?}"
mkdir -p "$ROOT/raw"
run() (
  cd "$ROOT/$1"
  out="$ROOT/raw/$1-$2-$3-$4"
  test ! -e "$out"
  node runner.mjs "$2" "$3" "$4" > "$out" 2>&1 || { tail -20 "$out";exit 1; }
  echo "$out"
)
for n in 1000 10000 100000;do
  for v in app stable beta;do
    run "$v" load "$n" 0
    run "$v" diagnose "$n" 0
  done
  order=(app stable beta)
  if [[ "$n" == 10000 ]];then order=(beta stable app);fi
  for r in 1 2 3;do
    for i in 0 1 2;do run "${order[$(((r+i-1)%3))]}" run "$n" "$r";done
  done
  if [[ "$n" == 10000 ]];then
    for v in app stable beta;do run "$v" pressure "$n" 1;done
  fi
done
