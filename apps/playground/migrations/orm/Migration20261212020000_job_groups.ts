import { Migration } from 'aonida/migrations'

export class Migration20261212020000_job_groups extends Migration {
  override up(): void {
    this.addSql("CREATE TABLE IF NOT EXISTS cms_job_group (id uuid PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('batch','chain')), status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','failed','cancelled')), total integer NOT NULL CHECK (total > 0), queued integer NOT NULL, running integer NOT NULL DEFAULT 0, succeeded integer NOT NULL DEFAULT 0, failed integer NOT NULL DEFAULT 0, cancelled integer NOT NULL DEFAULT 0, completed_steps integer NOT NULL DEFAULT 0, current_step integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz);")
    this.addSql('ALTER TABLE cms_job_execution ADD COLUMN IF NOT EXISTS group_id uuid REFERENCES cms_job_group(id) ON DELETE CASCADE;')
    this.addSql("ALTER TABLE cms_job_execution ADD COLUMN IF NOT EXISTS group_kind text CHECK (group_kind IS NULL OR group_kind IN ('batch','chain'));")
    this.addSql('ALTER TABLE cms_job_execution ADD COLUMN IF NOT EXISTS group_step integer;')
    this.addSql("CREATE INDEX IF NOT EXISTS ix_cms_job_group_execution ON cms_job_execution (group_id, group_step);")
  }
}
