import { Migration } from '@aonida/database-postgres'

/** Generated from the compiled schema. Review it before applying. Migrations are forward-only: undo a change with a new migration. */
export class Migration20261207005505_missing_revision_locale_indexes extends Migration {
  override up(): void {
    this.addSql("create index \"ix_articles_revisions_locale\" on \"articles_revisions\" (\"locale\") where locale IS NOT NULL;")
    this.addSql("create index \"ix_site_settings_revisions_locale\" on \"site_settings_revisions\" (\"locale\") where locale IS NOT NULL;")
  }
}
