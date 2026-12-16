# Only for the idle disposable C fixture with one seeded asset and no other uploads.
test "$PROFILE" = C
test -f "$trial/owned"
check_storage() {
  test "$(sql 'select count(*) from asset')" = 1
  test "$(sql "select count(*) from aonida_media.media where state='ready'")" = 1
  test "$(run worker sh -ec 'find /media -type f | wc -l')" -eq 2
}
check_storage
test "$(sql 'select count(*) from aonida_media.media')" = 1
sed 's|"media:/media"|"media:/media:ro"|' compose.yaml |
  "$engine" compose -p "$Q" -f - --profile advanced --profile tools up -d --force-recreate --no-deps --wait --wait-timeout 60 peer edge2
probe readonly
check_storage
test "$(sql "select count(*) from aonida_media.media where state='staged'")" = 1
dc up -d --force-recreate --no-deps --wait --wait-timeout 60 peer edge2
# The failed request is finished, the volume has no new bytes and the client is idle.
reconcile failed-upload
check_storage
test "$(sql 'select count(*) from aonida_media.media')" = 1
probe check
