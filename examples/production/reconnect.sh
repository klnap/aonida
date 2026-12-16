# Source after trial.sh and seed on an isolated C fixture with the supplied ephemeral Redis.
test "$PROFILE" = C
test -f "$trial/owned"
for phase in lost repeated retained replacement; do
  if [[ $phase = retained ]]; then "$engine" exec "$Q-redis-1" redis-cli save; fi
  if [[ $phase = replacement ]]; then dc up -d --force-recreate worker; fi
  echo "$phase"
  dc stop redis
  probe queue
  test "$(sql "select count(*) from aonida_jobs.cms_job_execution where input::text='78' and status='queued'")" = 1
  if [[ $phase = replacement ]]; then
    dc up -d --force-recreate --renew-anon-volumes redis
  else
    dc start redis
  fi
  for i in {1..30}; do
    pending=$(sql "select count(*) from aonida_jobs.cms_job_execution where input::text='78' and (status<>'succeeded' or attempts<>1 or result::text is distinct from '6084')")
    if [[ $pending = 0 ]]; then break; fi
    sleep 1
  done
  test "$pending" = 0
  test "$("$engine" exec "$Q-redis-1" redis-cli zcard bull:aonida-native-jobs:repeat)" = 1
  probe check
done
