// Native0001_workflows. The journal and compensation stack form one bounded run aggregate.
export const workflowSchemaStatements = [
  `CREATE TABLE workflow_run (
    id uuid PRIMARY KEY, name text NOT NULL, principal text NOT NULL, request_key text,
    fingerprint text NOT NULL, status text NOT NULL, delivery uuid, body jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (name, principal, request_key),
    CHECK (status IN ('queued','running','waiting','succeeded','failed','reconcile','compensating','compensationFailed','compensated','cancelled'))
  )`,
  `CREATE INDEX workflow_recovery ON workflow_run(updated_at) WHERE delivery IS NOT NULL`,
  `CREATE INDEX workflow_retention ON workflow_run(updated_at) WHERE delivery IS NULL`,
  `CREATE TABLE workflow_signal (
    token text PRIMARY KEY, event_id uuid, payload jsonb, run_id uuid, occurrence text, closed boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
  )`,
  `CREATE INDEX workflow_signal_retention ON workflow_signal(updated_at)`,
  `CREATE INDEX workflow_signal_run ON workflow_signal(run_id) WHERE NOT closed`,
]
