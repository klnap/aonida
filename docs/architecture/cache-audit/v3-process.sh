#!/usr/bin/env bash
# Run with a fresh disposable source copy and the Stage B service URLs.
set -eu
a=docs/architecture/cache-audit
: "${D:?}" "${B_VALKEY:?}"
sed -e 's/async set(k,v,t)/async replace(k,expected,v,t)/;s/store.set(k,v,t)/store.replace!(k,expected,v,t)/' \
    -e 's/expect(late.keys.at(-1)\[1\]).not.toBe(fresh.keys.at(-1)\[1\])/if(mode!=="memory")expect(late.keys.at(-1)[1]).toBe(fresh.keys.at(-1)[1])/' \
    -e '/^      await peer(.stop.)$/e cat docs/architecture/cache-audit/v3-process.txt' \
    "$a/b-process.txt" >"$D/v3-process.txt"
grep -q 'epoch rotated' "$D/v3-process.txt"
sed "s|docs/architecture/cache-audit/|$D/|" "$a/probe.sh" | bash -s -- v3-process
