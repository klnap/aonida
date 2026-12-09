import { Migration } from '@aonida/database-postgres'

/** Generated from the compiled schema. Review it before applying. Migrations are forward-only: undo a change with a new migration. */
export class Migration20261208220145_structured_tables_nested extends Migration {
  override up(): void {
    this.addSql("alter table \"products\" add \"table_group_contents\" jsonb null;")
    this.addSql("alter table \"products_locales\" add \"table_rows\" jsonb null, add \"table_blocks\" jsonb null;")
    this.addSql("alter table \"products_locales_published\" add \"table_rows\" jsonb null, add \"table_blocks\" jsonb null;")
    this.addSql("alter table \"products_published\" add \"table_group_contents\" jsonb null;")
  }
}
