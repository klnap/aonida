import { Migration } from 'aonida/migrations'

/** Record leases for persistent Jobs worker processes; expired rows remain briefly for diagnostics. */
export class Migration20261212050000_job_worker_heartbeat extends Migration {
  override up(): void {
    this.addSql(`CREATE TABLE IF NOT EXISTS cms_job_worker (
      id uuid PRIMARY KEY,
      started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      heartbeat_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      expires_at timestamptz NOT NULL,
      CHECK (expires_at > heartbeat_at)
    );`)
    this.addSql('CREATE INDEX IF NOT EXISTS ix_cms_job_worker_expiry ON cms_job_worker (expires_at);')
  }
}
