import { Migration } from '@aonida/database-postgres'

/** Index every status by the instants used by the bounded editorial calendar range queries. */
export class Migration20261209224500_calendar_range_indexes extends Migration {
  override up(): void {
    this.addSql('CREATE INDEX IF NOT EXISTS ix_cms_publication_schedule_calendar_start ON cms_publication_schedule (starts_at, id);')
    this.addSql('CREATE INDEX IF NOT EXISTS ix_cms_publication_schedule_calendar_end ON cms_publication_schedule (ends_at, id);')
    this.addSql('CREATE INDEX IF NOT EXISTS ix_cms_content_release_calendar_time ON cms_content_release (scheduled_at, id);')
  }
}
