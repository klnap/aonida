import { Migration } from '@aonida/database-postgres'

/** Durable release definitions. Content remains owned by the document and publication tables. */
export class Migration20261209203000_content_releases extends Migration {
  override up(): void {
    this.addSql(`CREATE TABLE cms_content_release (
      id uuid PRIMARY KEY,
      name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
      description text CHECK (description IS NULL OR length(description) <= 2000),
      status text NOT NULL CHECK (status IN ('draft','scheduled','executing','completed','failed','conflict','cancelled','archived')),
      entries jsonb NOT NULL CHECK (jsonb_typeof(entries) = 'array'),
      scheduled_at timestamptz,
      time_zone text,
      execution_id uuid,
      history jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(history) = 'array'),
      created_by text NOT NULL,
      failure_code text CHECK (failure_code IS NULL OR length(failure_code) BETWEEN 1 AND 64),
      failure_message text CHECK (failure_message IS NULL OR length(failure_message) <= 1000),
      result jsonb,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
      CHECK ((status = 'scheduled' AND scheduled_at IS NOT NULL AND time_zone IS NOT NULL)
        OR status <> 'scheduled')
    );`)
    this.addSql('CREATE INDEX ix_cms_content_release_list ON cms_content_release (updated_at DESC, id);')
    this.addSql("CREATE INDEX ix_cms_content_release_due ON cms_content_release (scheduled_at, id) WHERE status = 'scheduled';")
  }
}
