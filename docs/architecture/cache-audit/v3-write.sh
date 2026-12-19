#!/usr/bin/env bash
# Keep B's forced collision, statement timeout, opposing acquisition and commit barrier.
set -eu
a=docs/architecture/cache-audit
: "${D:?}"
case "$1" in write|l1) ;; *) exit 2;; esac
sed '/^sed "s|docs\/architecture/,$d' "$a/c-extra.sh" | bash -s -- "$1"
file="$D/c-$1.txt"
# Literal TypeScript tagged templates.
# shellcheck disable=SC2016
sed -i -e "s/expect(errors.map(e=>e.code)).toEqual(\['40P01'\])/expect(errors).toEqual([])/" \
  -e '/expect(errors\[0\].where)/d' \
  -e 's/SELECT name FROM writers`/SELECT name FROM writers ORDER BY name`/g;s/SELECT name FROM authors`/SELECT name FROM authors ORDER BY name`/g' \
  -e '/SELECT name FROM authors ORDER BY name.*toHaveLength(1)/c\      expect(await sql`SELECT name FROM authors ORDER BY name`).toEqual([{name:"X"},{name:"Y"}])' \
  -e "s/\[{name:'Recovered'}\]/[{name:'Recovered'},{name:'Recovered'}]/" "$file"
grep -q 'expect(errors).toEqual' "$file"
sed "s|docs/architecture/cache-audit/|$D/|" "$a/probe.sh" | bash -s -- "c-$1"
