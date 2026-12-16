set -eu
source ./trial.sh
echo epoch,connections,queued,running,failed,succeeded,workflows,deliveries
for i in {1..34};do
sql "select concat_ws(',',extract(epoch from now())::bigint,(select count(*) from pg_stat_activity where datname='cms' and pid<>pg_backend_pid()),count(*) filter(where status='queued'),count(*) filter(where status='running'),count(*) filter(where status='failed'),count(*) filter(where status='succeeded'),(select count(*) from aonida_workflows.workflow_run where status='succeeded'),(select count(*) from aonida_outbox.content_outbox_delivery where status='accepted')) from aonida_jobs.cms_job_execution"
sleep 59.8
done
