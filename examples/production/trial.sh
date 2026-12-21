# Source from the copied fixture directory. Only use fresh disposable trial projects.
set -euo pipefail
umask 077
: "${Q:?choose a fresh ax151 + lowercase alphanumeric project name}" "${PROFILE:?A, B or C}" "${IMAGE:?local tag}" "${BUILDER:?local build tag}"
[[ $Q =~ ^ax151[a-z0-9]{4,16}$ && $PROFILE =~ ^[ABC]$ ]] || return 1
export PROFILE IMAGE BUILDER
engine=${ENGINE:-docker}
base=node:26.13.1-bookworm-slim
trial="$PWD/$Q"
dc() { "$engine" compose -p "$Q" -f - --profile tools --profile advanced "$@" <compose.yaml; }
run() {
  "$engine" exec "$Q-$1-1" sh -ec 'export DATABASE_URL="postgres://cms:$(cat /keys/db)@db/cms"; shift; exec "$@"' -- "$@"
}
sql() { "$engine" exec "$Q-db-1" psql -U cms -d cms -v ON_ERROR_STOP=1 -Atc "$1"; }
probe() { run client node probe.mjs "$1"; }
fresh() {
  mkdir "$trial"
  for resource in keys media database; do
    if "$engine" volume inspect "${Q}_$resource" >/dev/null 2>&1; then echo "Volume already exists" >&2; return 1; fi
  done
  test -z "$("$engine" ps -aq --filter "label=com.docker.compose.project=$Q")"
  test -z "$("$engine" network ls -q --filter "name=^${Q}_default$")"
  mkdir "$trial/keys"
  for k in secret password setup db; do openssl rand -hex 32 >"$trial/keys/$k"; done
  openssl rand -base64 32 >"$trial/keys/receipts"
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout "$trial/keys/tls.key" -out "$trial/keys/tls.crt" \
    -subj /CN=cms -addext subjectAltName=DNS:cms,DNS:peer,DNS:localhost,IP:127.0.0.1
  if [[ -n ${1:-} ]]; then
    # Retain the application's auth key and synthetic login. Rotate DB, TLS and setup material.
    cp "$1/secret" "$1/receipts" "$1/password" "$trial/keys/"
  fi
  for resource in keys media; do "$engine" volume create --label "trial=$Q" "${Q}_$resource"; done
  tar -C "$trial/keys" -c . | "$engine" run --network none --rm -i -v "${Q}_keys:/keys" -v "${Q}_media:/media" "$base" \
    sh -ec 'tar -xf - -C /keys; mkdir /media/.volume; chown -R node:node /keys /media; chmod 750 /media; chmod 755 /keys; chmod 444 /keys/db'
  touch "$trial/owned"
  dc up -d db mail
  if [[ $PROFILE = C ]]; then dc up -d redis; fi
  for i in {1..60}; do
    if "$engine" exec "$Q-db-1" pg_isready -h 127.0.0.1 -U cms -d cms >/dev/null; then return; fi
    sleep 1
  done
  return 1
}
bootstrap() {
  dc up -d project
  run project bun run aonida migrate --json
  "$engine" exec -d "$Q-project-1" sh -ec 'export AONIDA_SETUP_TOKEN=$(cat /keys/setup) NODE_ENV=development AUTH_BASE_URL=http://127.0.0.1:4173 DATABASE_URL="postgres://cms:$(cat /keys/db)@db/cms"; echo $$ >/tmp/dev.pid; exec bun node_modules/.bin/aonida dev --built >/tmp/devlog 2>&1'
  "$engine" exec -i "$Q-project-1" node --input-type=module <setup.mjs
  "$engine" exec "$Q-project-1" sh -ec 'kill -TERM "$(cat /tmp/dev.pid)"'
  dc stop project
}
serve() {
  dc up -d client cms edge
  if [[ $PROFILE != A ]]; then dc up -d worker; fi
  if [[ $PROFILE = C ]]; then dc up -d peer edge2 worker2; fi
  dc up -d --wait --wait-timeout 60 --no-recreate cms
  if [[ $PROFILE = C ]]; then dc up -d --wait --wait-timeout 60 --no-recreate peer; fi
}
# Compare all populated application tables (including owner schemas) before admission.
fingerprint() {
  "$engine" exec -i "$Q-db-1" psql -X -U cms -d cms -v ON_ERROR_STOP=1 -At <<'SQL'
select format('select %L, count(*), encode(sha256(convert_to(string_agg(row_data, chr(10) order by row_data collate "C"), ''UTF8'')), ''hex'') from (select to_jsonb(t)::text row_data from %I.%I t) r having count(*) > 0',
  schemaname || '.' || tablename, schemaname, tablename)
from pg_tables where schemaname not in ('pg_catalog', 'information_schema')
order by schemaname, tablename
\gexec
SQL
  "$engine" run --rm --network none -v "${Q}_media:/media:ro" "$base" \
    sh -ec 'cd /media; find . -type f -exec sha256sum {} + | LC_ALL=C sort'
}
backup() {
  local dest=$1
  mkdir "$dest"
  dc stop edge edge2
  dc stop cms peer worker worker2 project
  for service in cms peer worker worker2; do
    if [[ -n $(dc ps -aq "$service") ]]; then
      test "$("$engine" inspect "$Q-$service-1" --format '{{.State.ExitCode}}')" = 0
    fi
  done
  # The idle client only holds test IDs. Exclude its login cookie.
  run client node -e "const {cookie,...ids}=JSON.parse(require('fs').readFileSync('/tmp/state'));console.log(JSON.stringify(ids))" >"$dest/ids"
  dc stop client
  test "$(sql "select count(*) from pg_stat_activity where datname='cms' and pid<>pg_backend_pid() and backend_type='client backend'")" = 0
  fingerprint >"$dest/state"
  "$engine" exec "$Q-db-1" pg_dump -U cms -d cms -Fc >"$dest/db.dump"
  "$engine" run --rm --network none -v "${Q}_media:/media:ro" "$base" tar -C /media -cf - . >"$dest/media.tar"
  (cd "$dest"; sha256sum state ids db.dump media.tar >SHA256SUMS)
}
restore() {
  local src=$1
  (cd "$src"; sha256sum -c SHA256SUMS)
  fresh "$2"
  "$engine" exec -i "$Q-db-1" pg_restore -U cms -d cms --single-transaction --exit-on-error <"$src/db.dump"
  "$engine" run --rm -i --network none -v "${Q}_media:/media" "$base" tar -C /media -xf - <"$src/media.tar"
  fingerprint | cmp - "$src/state"
  dc up -d client
  "$engine" exec -i "$Q-client-1" sh -ec 'umask 077; cat >/tmp/state' <"$src/ids"
}
dispose() {
  test -f "$trial/owned"
  for resource in keys media; do
    test "$("$engine" volume inspect "${Q}_$resource" --format '{{index .Labels "trial"}}')" = "$Q"
  done
  dc down --volumes
  "$engine" volume rm "${Q}_keys" "${Q}_media"
}
reconcile() {
  "$engine" exec -i "$Q-client-1" sh -ec 'export DATABASE_URL="postgres://cms:$(cat /keys/db)@db/cms"; exec node --input-type=module - "$@"' -- "$@" <reconcile.mjs
}
